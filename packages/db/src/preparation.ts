import {
  toUtcDayIso,
  type SaveWalletApprovalSessionInput,
  type UpdateSessionDelegationPatch,
} from './store';

export function draftPeriod(input: SaveWalletApprovalSessionInput, createdAt: string) {
  const proof = input.preparation;
  const { intent } = input.prepared;
  const scope =
    input.sessionKind === 'cctp_convert'
      ? 'fx_convert'
      : input.sessionKind === 'transfer' || input.sessionKind === 'claimable_link'
        ? 'remittance'
        : null;
  if (
    !proof?.id ||
    !proof.termsHash ||
    !scope ||
    !input.approvalId ||
    input.consumedAt ||
    !Number.isSafeInteger(proof.amountCents) ||
    proof.amountCents <= 0 ||
    !intent ||
    typeof intent !== 'object' ||
    !('displayCurrency' in intent) ||
    intent.displayCurrency !== 'USD' ||
    !('displayAmountCents' in intent) ||
    intent.displayAmountCents !== proof.amountCents ||
    !Number.isFinite(Date.parse(createdAt))
  )
    throw new Error('DELEGATION_UNAVAILABLE');
  const day = toUtcDayIso(createdAt);
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return {
    scope,
    day,
    monday: date.toISOString().slice(0, 10),
    monthStart: day.slice(0, 8) + '01',
  } as const;
}

export function editedTerms(patch: UpdateSessionDelegationPatch) {
  if (
    patch.delegateLabel !== undefined ||
    patch.allowedCorridors !== undefined ||
    patch.scopeKind !== undefined ||
    patch.expiresAt !== undefined ||
    patch.maxDailyCents !== undefined ||
    patch.maxPerTxCents !== undefined
  )
    return null;
  return patch.expectedStatus === 'staged' && patch.status === 'active'
    ? patch.termsHash
    : undefined;
}
