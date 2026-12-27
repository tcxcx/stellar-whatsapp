# Wallet access and recovery

## What the customer can do

A customer who still has the registered passkey can authenticate on the wallet
origin. If the customer's passkey provider syncs that credential, the same key
can be available on another device. Pasillo never sends a seed, recovery phrase
or passkey in a message.

The WhatsApp identity routes conversations and helps start a browser session.
It does not sign a transaction. Neither a number reassignment, a successful
identity check nor a Desk approval gives an operator the owner's passkey.

## What is unavailable

The API returns `503 RECOVERY_UNAVAILABLE` for new guardian grants, account
registration with guardian IDs and `POST /v1/recovery/initiate`. Earlier links
cannot authorize a new grant. The wallet hides the action and warns customers
with a recorded prior grant. These checks do not change rules that already
exist on-chain. Reconcile any legacy rules against the actual account before
enabling a broader rollout.

A signer authorized for the account's default context can have spending
authority. The [Stellar account contract](https://github.com/OpenZeppelin/stellar-contracts/blob/v0.8.0/packages/accounts/src/smart_account/mod.rs#L77-L97)
and the [approval checks](../../apps/api/src/approval/routes.ts) are the
relevant boundaries. A guardian label in a database cannot restrict an on-chain
signer. The existing account integration does not enforce a recovery-only
quorum, an owner cancellation window and a delay across both wallets.

## If the passkey or number is lost

1. Treat the report as a request to investigate. Keep the old wallet separate
   from any new account. Do not match customers by a phone suffix.
2. Check the account identifiers, active sessions and actual signers through
   approved support procedures. Do not ask for a seed, a one-time approval URL,
   a passkey export or a verification code in chat.
3. If the customer cannot access an existing passkey, explain that Pasillo
   cannot replace the signer or transfer ownership through support. No automatic
   phone reassignment or social recovery path is available.

Before offering social recovery, require a deployed recovery-only rule on
each participating chain. Prove the quorum, delay, notice and owner veto.
Exercise signer replacement, loss of a guardian, cancellation, stale requests
and a compromised WhatsApp identity with a disposable account. Require a
separate review of that change before enabling it.
