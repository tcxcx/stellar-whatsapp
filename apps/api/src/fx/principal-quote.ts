import { type D1DatabaseLike, hashSecretToken } from '@stellar-whatsapp/db';
import { openValue, sealValue } from '../approval/finality';
import { walletStatement } from '../wallet-session';
import {
  findSupportedFxPair,
  type ArcFxChainRegistry,
  type FxQuoteResult,
  type FxRouterExecuteRequest,
  type FxRouterExecuteOutcome,
} from './stablefx';

interface Principal {
  db: D1DatabaseLike;
  secret: string;
  address: string;
  registry: ArcFxChainRegistry;
  now: () => Date;
}
interface RecordRow {
  terms_hash: string;
  sealed_terms: string;
  request_hash: string | null;
  sealed_outcome: string | null;
}
function quoteHash({ registry, address }: Principal, quoteId: string) {
  return hashSecretToken(
    JSON.stringify([registry.chainId, address.toLowerCase(), quoteId]),
    'pasillo:principal-quote:v1'
  );
}
function matches(quote: FxQuoteResult, registry: ArcFxChainRegistry) {
  return (
    quote.chainId === registry.chainId &&
    quote.settlementNetwork === registry.network &&
    registry.assets[quote.fromAsset]?.address.toLowerCase() ===
      quote.fromAssetAddress.toLowerCase() &&
    registry.assets[quote.toAsset]?.address.toLowerCase() === quote.toAssetAddress.toLowerCase() &&
    !!findSupportedFxPair(registry, quote.fromAsset, quote.toAsset)
  );
}

export async function rememberPrincipalQuote(input: Principal, quote: FxQuoteResult) {
  const expiration = Date.parse(quote.expiresAt);
  const now = input.now().getTime();
  if (
    !matches(quote, input.registry) ||
    !(expiration > now) ||
    !quote.quoteId ||
    quote.quoteId.length > 120
  )
    return false;
  const id = await quoteHash(input, quote.quoteId);
  const termsHash = await hashSecretToken(JSON.stringify(quote), 'pasillo:principal-terms:v1');
  const sealed = await sealValue(input.secret, `quote:${id}:${termsHash}`, quote);
  const result = await walletStatement(
    input.db,
    `INSERT INTO fx_principal_quotes(quote_hash,terms_hash,sealed_terms,expires_at) VALUES(?,?,?,?)
   ON CONFLICT(quote_hash) DO UPDATE SET sealed_terms=excluded.sealed_terms
   WHERE terms_hash=excluded.terms_hash AND submitted_at IS NULL
   RETURNING quote_hash`,
    id,
    termsHash,
    sealed,
    expiration
  ).first();
  return Boolean(result);
}

type Attempt =
  | {
      ok: false;
      code:
        | 'QUOTE_NOT_FOUND'
        | 'QUOTE_EXPIRED'
        | 'IDEMPOTENCY_CONFLICT'
        | 'TRADE_IN_PROGRESS'
        | 'UNSUPPORTED_PAIR'
        | 'FX_PAIRS_UNAVAILABLE';
      status: 404 | 409 | 503;
    }
  | { ok: true; quote: FxQuoteResult; outcome: FxRouterExecuteOutcome };

export async function executePrincipalQuote(
  input: Principal,
  request: FxRouterExecuteRequest,
  execute: (trade: FxRouterExecuteRequest) => Promise<FxRouterExecuteOutcome>
): Promise<Attempt> {
  const id = await quoteHash(input, request.quoteId);
  const key = await hashSecretToken(
    JSON.stringify([input.registry.chainId, input.address.toLowerCase(), request.idempotencyKey]),
    'pasillo:principal-execution:v1'
  );
  const fingerprint = await hashSecretToken(
    JSON.stringify([id, key, request.provider ?? 'auto', request.minReceiveAmount ?? null]),
    'pasillo:principal-request:v1'
  );
  const binding = `trade:${fingerprint}`;
  const read = async () =>
    (await walletStatement(
      input.db,
      'SELECT terms_hash,sealed_terms,request_hash,sealed_outcome FROM fx_principal_quotes WHERE quote_hash=?',
      id
    ).first()) as RecordRow | null;
  const row = await read();
  if (!row) return { ok: false, code: 'QUOTE_NOT_FOUND', status: 404 };
  const quote = (await openValue(
    input.secret,
    `quote:${id}:${row.terms_hash}`,
    row.sealed_terms
  )) as FxQuoteResult;
  const replay = async (prior: RecordRow | null): Promise<Attempt> => {
    if (prior?.request_hash !== fingerprint)
      return { ok: false, code: 'IDEMPOTENCY_CONFLICT', status: 409 };
    if (!prior.sealed_outcome) return { ok: false, code: 'TRADE_IN_PROGRESS', status: 409 };
    return {
      ok: true,
      quote,
      outcome: (await openValue(
        input.secret,
        binding,
        prior.sealed_outcome
      )) as FxRouterExecuteOutcome,
    };
  };
  if (row.request_hash) return replay(row);
  if (input.registry.upstreamStatus === 'unavailable')
    return { ok: false, code: 'FX_PAIRS_UNAVAILABLE', status: 503 };
  if (
    quote.quoteId !== request.quoteId ||
    (request.provider && request.provider !== 'auto' && request.provider !== quote.providerId) ||
    !matches(quote, input.registry)
  )
    return { ok: false, code: 'UNSUPPORTED_PAIR', status: 409 };
  const now = input.now().getTime();
  if (!(Date.parse(quote.expiresAt) > now))
    return { ok: false, code: 'QUOTE_EXPIRED', status: 409 };
  const reserved = await walletStatement(
    input.db,
    `UPDATE OR IGNORE fx_principal_quotes SET execution_key=?,request_hash=?,submitted_at=?
  WHERE quote_hash=? AND terms_hash=? AND submitted_at IS NULL AND expires_at>? RETURNING quote_hash`,
    key,
    fingerprint,
    now,
    id,
    row.terms_hash,
    now
  ).first();
  if (!reserved) return replay(await read());
  const outcome = await execute({ ...request, expectedQuote: quote });
  const sealed = await sealValue(input.secret, binding, outcome);
  await walletStatement(
    input.db,
    'UPDATE fx_principal_quotes SET sealed_outcome=? WHERE quote_hash=? AND request_hash=? AND sealed_outcome IS NULL',
    sealed,
    id,
    fingerprint
  ).run();
  return { ok: true, quote, outcome };
}
