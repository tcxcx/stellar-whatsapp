import { stellarReceiptAccounts } from '../../packages/wallet-stellar/src/submission';
import { readFileSync } from 'node:fs';
import { arcTransferLog, getCanonicalArcRegistry } from '../../apps/api/src/fx/stablefx/registry';
import { ALLOWED_SAC_ASSETS } from '../../packages/wallet-stellar/src/constants';

function contracts(values: string[], pattern: RegExp) {
  if (!values.length || values.some((value) => !pattern.test(value)))
    throw new Error('Empty or invalid asset registry.');
  return [...new Set(values)].map((value) => "'" + value + "'").join(', ');
}

export function renderTurbo(stage: string, origin: string, receiptAccounts?: string) {
  if ((stage !== 'testnet' && stage !== 'mainnet') || !URL.canParse(origin)) {
    throw new Error('Usage: bun infra/stellar/render.ts testnet|mainnet <https-worker-origin>');
  }
  const worker = new URL(origin);
  if (
    worker.protocol !== 'https:' ||
    (origin !== worker.origin && origin !== worker.origin + '/')
  ) {
    throw new Error('Supply a bare HTTPS Worker origin without credentials, path or query.');
  }
  const stellar = Object.values(ALLOWED_SAC_ASSETS[`stellar-${stage}`]).map(
    (asset) => asset.contractId
  );
  const arc = getCanonicalArcRegistry(stage === 'mainnet' ? 5042 : 5042002).assetList.map(
    (asset) => arcTransferLog(asset).address
  );
  const template = new URL('../goldsky/pasillo-deposits.pipeline.yaml', import.meta.url);
  const accounts = stellarReceiptAccounts(receiptAccounts);
  const yaml = readFileSync(template, 'utf8')
    .replaceAll('__STAGE__', stage)
    .replace('__STELLAR_CONTRACTS__', contracts(stellar, /^C[A-Z2-7]{55}$/))
    .replace('__ARC_CONTRACTS__', contracts(arc, /^0x[0-9a-f]{40}$/))
    .replaceAll('__ORIGIN__', worker.origin);
  if (accounts.length)
    return yaml.replaceAll('__STELLAR_RECEIPT_ACCOUNTS__', contracts(accounts, /^G[A-Z2-7]{55}$/));
  const templateData = Bun.YAML.parse(yaml) as Record<
    'sources' | 'transforms' | 'sinks',
    Record<string, unknown>
  >;
  delete templateData.sources['stellar_' + stage + '_transactions'];
  delete templateData.transforms['pasillo_stellar_transactions'];
  delete templateData.sinks['pasillo_stellar_receipts'];
  return Bun.YAML.stringify(templateData, null, 2);
}

if (import.meta.main) {
  const [stage = '', origin = ''] = Bun.argv.slice(2);
  console.log(renderTurbo(stage, origin, Bun.env.STELLAR_RECEIPT_ACCOUNTS));
}
