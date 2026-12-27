import { test, expect } from 'bun:test';
import {
  Keypair,
  Networks,
  xdr,
  Transaction,
  Address,
  buildAuthorizationEntryPreimage,
  hash,
} from '@stellar/stellar-sdk';
import { bytesToBase64Url } from '@stellar-whatsapp/wallet-core';
import { loginFixture, readEntries, encodeEntries } from './testing/anchor-login';
import { generatePasskeyFixture, signWebAuthnChallenge } from './testing/passkeys';
import { prepareSep45Challenge, completeSep45Login } from './sep45';

function fixture() {
  const anchor = loginFixture();
  const used: string[] = [];
  let posted: xdr.SorobanAuthorizationEntry[] = [];
  let invoked: xdr.SorobanAuthorizationEntry[] = [];
  const state = {
    toml: anchor.toml,
    challenge: () => anchor.challenge(),
    simulation: () => anchor.simulation(),
    current: anchor.ledger,
  };
  const fetchImpl = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.href === anchor.origin + '/.well-known/stellar.toml') return new Response(state.toml);
      if (url.href === anchor.transfer + '/info')
        return Response.json({ deposit: { USDC: { enabled: true } } });
      if (url.href.split('?')[0] === anchor.endpoint) {
        if (init?.method === 'POST') {
          used.push('exchange');
          posted = readEntries(JSON.parse(String(init.body)).authorization_entries);
          return Response.json({ token: 'provider-response' });
        }
        used.push('challenge');
        expect(url.searchParams.get('account')).toBe(anchor.account);
        expect(url.searchParams.get('client_domain')).toBe(anchor.clientDomain);
        return Response.json(await state.challenge());
      }
      const { method, params } = JSON.parse(String(init?.body));
      used.push(method);
      if (method === 'getLatestLedger')
        return Response.json({ result: { sequence: state.current } });
      if (method === 'simulateTransaction') {
        expect(params.authMode).toBe('enforce');
        const tx = new Transaction(params.transaction, Networks.TESTNET);
        expect([anchor.client.publicKey(), anchor.server.publicKey()]).not.toContain(tx.source);
        const op = tx.operations[0]!;
        if (op.type !== 'invokeHostFunction') throw Error('Expected one login contract call');
        expect(tx.operations).toHaveLength(1);
        expect(
          op.func.type === 'hostFunctionTypeInvokeContract' &&
            op.func.invokeContract.functionName.toString()
        ).toBe('web_auth_verify');
        invoked = op.auth ?? [];
        return Response.json({ result: state.simulation() });
      }
      throw Error('Unexpected request');
    },
    { preconnect: fetch.preconnect }
  );
  const common = { binding: anchor.binding, fetchImpl };
  const start = () => prepareSep45Challenge(common);
  async function prepare() {
    const pending = await start();
    const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
    const { clientDataBytes, authData, sig } = await signWebAuthnChallenge({
      privateKey: keyPair.privateKey,
      challengeBase64Url: pending.challenge,
      rpId: anchor.clientDomain,
      origin: 'https://' + anchor.clientDomain,
      asDer: true,
    });
    const credentialId = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    return {
      ...common,
      pending,
      clientSecret: anchor.client.secret(),
      passkey: {
        credentialId,
        counter: 0,
        createdAt: new Date().toISOString(),
        rpId: anchor.clientDomain,
        publicKeySpkiBase64Url: spkiBase64Url,
      },
      proof: {
        credentialId,
        clientDataJSONBase64Url: bytesToBase64Url(clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(authData),
        signatureBase64Url: bytesToBase64Url(sig),
        expectedOrigin: 'https://' + anchor.clientDomain,
        expectedRpId: anchor.clientDomain,
      },
    };
  }
  return { anchor, state, used, prepare, start, posted: () => posted, invoked: () => invoked };
}

test('contract login verifies all three signatures and simulates exactly what the anchor receives without broadcasting', async () => {
  const f = fixture();
  const input = await f.prepare();
  expect(f.used).not.toContain('exchange');
  expect(await completeSep45Login(input)).toMatchObject({ token: 'provider-response', counter: 1 });
  expect(f.used.filter((m) => m !== 'getLatestLedger')).toEqual([
    'challenge',
    'simulateTransaction',
    'exchange',
  ]);
  expect(f.posted()).toHaveLength(3);
  expect(encodeEntries(f.posted())).toBe(encodeEntries(f.invoked()));
  for (const e of f.posted()) {
    const c = e.credentials;
    if (c.type !== 'sorobanCredentialsAddress') throw Error('missing signer');
    const address = Address.fromScAddress(c.address.address).toString();
    const s = c.address.signature;
    if (address === f.anchor.account) {
      expect(s.type).toBe('scvMap');
      continue;
    }
    const sig = s.type === 'scvVec' && s.vec?.[0];
    const value = sig && sig.type === 'scvMap' && sig.map?.[1]?.val;
    const payload = hash(
      buildAuthorizationEntryPreimage(
        e,
        c.address.signatureExpirationLedger,
        Networks.TESTNET
      ).toXdr()
    );
    expect(
      value &&
        value.type === 'scvBytes' &&
        Keypair.fromPublicKey(address).verify(payload, value.bytes.toBytes())
    ).toBe(true);
  }
});

test('contract login rejects mismatched provider identity or transaction instructions before prompting', async () => {
  const f = fixture();
  const variants: NonNullable<Parameters<typeof f.anchor.challenge>[0]>[] = [
    { args: { account: f.anchor.authContract } },
    { args: { home_domain: 'other.example' } },
    { args: { nonce: '' } },
    { args: { extra: 'unverified' } },
    { args: { client_domain: 'other.example' } },
    { args: { client_domain_account: Keypair.random().publicKey() } },
    { args: { web_auth_domain: 'other.example' } },
    { contract: f.anchor.account },
    { method: 'approve' },
    { nested: true },
    { withoutClient: true },
    { expiration: f.anchor.ledger },
    { network: Networks.PUBLIC },
  ];
  for (const options of variants) {
    f.state.challenge = () => f.anchor.challenge(options);
    await expect(f.start()).rejects.toThrow();
  }
  const r = await f.anchor.challenge();
  const entries = readEntries(r.authorization_entries);
  f.state.challenge = async () => ({
    ...r,
    authorization_entries: encodeEntries([entries[0]!, entries[0]!, entries[1]!]),
  });
  await expect(f.start()).rejects.toThrow();
  f.state.challenge = async () => ({ ...r, network_passphrase: Networks.PUBLIC });
  await expect(f.start()).rejects.toThrow();
  f.state.challenge = () => f.anchor.challenge();
  f.state.toml = f.state.toml.replace(f.anchor.authContract, f.anchor.account);
  await expect(f.start()).rejects.toThrow();
  expect(f.used).not.toContain('exchange');
});

test('no login signatures reach the anchor on an expired, changed or stateful simulation', async () => {
  const f = fixture();
  const input = await f.prepare();
  const finish = () => completeSep45Login(input);
  await expect(
    completeSep45Login({ ...input, clientSecret: Keypair.random().secret() })
  ).rejects.toThrow();
  await expect(
    completeSep45Login({ ...input, pending: { ...input.pending, challenge: crypto.randomUUID() } })
  ).rejects.toThrow();
  await expect(
    completeSep45Login({ ...input, passkey: { ...input.passkey, counter: 1 } })
  ).rejects.toThrow();
  f.state.simulation = () => f.anchor.simulation(true);
  await expect(finish()).rejects.toThrow();
  f.state.simulation = () => ({ ...f.anchor.simulation(), latestLedger: f.anchor.ledger + 5000 });
  await expect(finish()).rejects.toThrow();
  f.state.simulation = () => ({ ...f.anchor.simulation(), error: 'not authorized' });
  await expect(finish()).rejects.toThrow();
  expect(f.used).toContain('simulateTransaction');
  expect(f.used).not.toContain('exchange');
});
