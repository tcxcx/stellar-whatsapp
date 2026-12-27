import { Keypair } from '@stellar/stellar-sdk';
import type { RampWorkerEnv } from '../ramp/routes';
export const quoteBindings: RampWorkerEnv = {
  STELLAR_NETWORK: 'stellar-testnet',
  RAMP_AUTH_URL: 'https://partner.example.org/auth',
  RAMP_AUTH_TOKEN: 'signed-auth',
  RAMP_CALLBACK_ORIGIN: 'https://api.example.org',
  MONEYGRAM_ANCHOR_DOMAIN: 'extmgxanchor.moneygram.com',
  MONEYGRAM_WEBHOOK_PUBLIC_KEY: Keypair.random().publicKey(),
  MONEYGRAM_CONTRACT_ACCOUNTS_ENABLED: 'true',
  MONEYGRAM_CASH_COUNTRIES: 'EC,SV,MX',
  RAMP_ESTIMATE_TTL_SECONDS: '90',
};

export function quoteFetch(
  details: Record<string, unknown> = { fee_fixed: 0.25, fee_percent: 0.5, fee_minimum: 0.45 }
) {
  return Object.assign(
    async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://extmgxanchor.moneygram.com/.well-known/stellar.toml') {
        return new Response('TRANSFER_SERVER_SEP0024 = "https://extmgxanchor.moneygram.com/sep24"');
      }
      if (url === 'https://extmgxanchor.moneygram.com/sep24/info') {
        return Response.json({
          withdraw: { USDC: { enabled: true, min_amount: 2, max_amount: 400, ...details } },
          deposit: {},
        });
      }
      throw Error('Unexpected provider request');
    },
    { preconnect: globalThis.fetch.preconnect }
  );
}
