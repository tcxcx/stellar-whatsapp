import { expect, test } from 'bun:test';
import { Address, Transaction, xdr } from '@stellar/stellar-sdk';
import { bytesToBase64Url, type CanonicalTransferIntent } from '@stellar-whatsapp/wallet-core';
import {
  STELLAR_PINNED_CONTRACTS,
  createOpenZeppelinChannelsRelayerProxy,
  createStellarWalletAdapter,
  encodeMuxedAccountAddress,
} from './index';
import { generatePasskeyFixture, signWebAuthnChallenge } from './testing/passkeys';

test('recording, signed simulation and relay preserve the same muxed withdrawal destination', async () => {
  const network = 'stellar-testnet';
  const net = STELLAR_PINNED_CONTRACTS.testnet;
  const base = net.usdcClassicIssuer;
  const recipientAddress = encodeMuxedAccountAddress(base, '18446744073709551615');
  const requests: string[] = [];
  const checkTransfer = (host: xdr.HostFunction, auth?: xdr.SorobanAuthorizationEntry) => {
    if (host.type !== 'hostFunctionTypeInvokeContract') throw Error('Expected a transfer');
    const transfer = host.invokeContract;
    expect(transfer.functionName.toString()).toBe('transfer');
    const to = transfer.args[1];
    if (to?.type !== 'scvAddress') throw Error('Missing recipient');
    expect(to.address.type).toBe('scAddressTypeMuxedAccount');
    expect(Address.fromScAddress(to.address).toString()).toBe(recipientAddress);
    if (auth) {
      const fn = auth.rootInvocation.function;
      if (fn.type !== 'sorobanAuthorizedFunctionTypeContractFn')
        throw Error('Missing authorization');
      expect(fn.contractFn.toXdr('base64')).toBe(transfer.toXdr('base64'));
    }
  };
  const adapter = createStellarWalletAdapter({
    defaultSignatureExpirationLedger: 6_500_000,
    async fetchImpl(_, init) {
      const { method, params } = JSON.parse(String(init?.body));
      expect(method).toBe('simulateTransaction');
      const op = new Transaction(params.transaction, net.networkPassphrase).operations[0];
      if (op?.type !== 'invokeHostFunction') throw Error('Expected a simulated transfer');
      expect(op.auth ?? []).toHaveLength(params.authMode === 'record' ? 0 : 1);
      checkTransfer(op.func, op.auth?.[0]);
      requests.push(params.authMode);
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: {
          latestLedger: 6_499_900,
          minResourceFee: '100000',
          results: [{ xdr: xdr.ScVal.scvVoid().toXdr('base64') }],
        },
      });
    },
    relayerProxy: createOpenZeppelinChannelsRelayerProxy({
      channelsClient: {
        async submitSorobanTransaction({ func, auth }) {
          expect(auth).toHaveLength(1);
          checkTransfer(
            xdr.HostFunction.fromXdr(func, 'base64'),
            xdr.SorobanAuthorizationEntry.fromXdr(auth[0]!, 'base64')
          );
          requests.push('relay');
          return {
            transactionId: 'tx_muxed',
            hash: 'c'.repeat(64),
            status: 'confirmed',
            latestLedger: 6_499_902,
          };
        },
      },
    }),
  });
  const { keyPair, spkiBase64Url } = await generatePasskeyFixture();
  const rpId = 'approve.pasillo.app';
  const origin = 'https://' + rpId;
  const credentialId = 'credential_muxed';
  const createdAt = '2026-12-24T20:00:00.000Z';
  const account = await adapter.createAccount({
    customerId: 'cust_muxed',
    network,
    passkey: { credentialId, publicKeySpkiBase64Url: spkiBase64Url, rpId, counter: 0, createdAt },
  });
  const intent: CanonicalTransferIntent = {
    intentId: 'wint_muxed',
    customerId: account.customerId,
    lane: 'customer_self_custody',
    actionKind: 'anchor_cashout',
    family: 'stellar',
    network,
    walletAddress: account.address,
    asset: 'USDC',
    assetDecimals: 7,
    recipientAddress,
    beneficiaryId: 'ben_anchor',
    amountMinor: '105000000',
    feeMinor: '0',
    displayCurrency: 'USD',
    displayAmountCents: 1050,
    displayFeeCents: 0,
    nonce: 'nonce_muxed',
    createdAt,
    expiresAt: '2026-12-24T20:10:00.000Z',
  };
  const prepared = await adapter.prepareTransaction({ account, intent });
  const envelope = JSON.parse(prepared.unsignedPayload);
  await Promise.all(
    [base, encodeMuxedAccountAddress(base, '18446744073709551614')].map(async (other) => {
      const altered = await adapter.prepareTransaction({
        account,
        intent: { ...intent, recipientAddress: other },
      });
      const hostFunctionXdr = JSON.parse(altered.unsignedPayload).hostFunctionXdr;
      const simulation = await adapter.simulateTransaction({
        prepared: {
          ...prepared,
          unsignedPayload: JSON.stringify({ ...envelope, hostFunctionXdr }),
        },
      });
      expect(simulation).toMatchObject({ ok: false, error: 'INVALID_SOROBAN_INVOCATION' });
    })
  );
  expect(requests).toEqual([]);
  const simulation = await adapter.simulateTransaction({ prepared });
  expect(simulation.ok).toBe(true);
  const assertion = await signWebAuthnChallenge({
    privateKey: keyPair.privateKey,
    challengeBase64Url: envelope.authDigestBase64Url,
    rpId,
    origin,
    asDer: true,
  });
  const payment = await adapter.submitTransaction({
    prepared,
    simulation,
    authorization: {
      method: 'passkey_webauthn',
      proof: {
        credentialId,
        expectedOrigin: origin,
        expectedRpId: rpId,
        clientDataJSONBase64Url: bytesToBase64Url(assertion.clientDataBytes),
        authenticatorDataBase64Url: bytesToBase64Url(assertion.authData),
        signatureBase64Url: bytesToBase64Url(assertion.sig),
      },
    },
  });
  expect(payment.status).toBe('confirmed');
  expect(requests).toEqual(['record', 'enforce', 'relay']);
});
