import type { PendingApprovalRecord } from '@stellar-whatsapp/db';
import { MESSAGE_REVIEW, type SupportedLanguageCode } from '@stellar-whatsapp/i18n';

export function MessagePreview({
  approval,
  locale,
}: {
  approval: Pick<PendingApprovalRecord, 'payload'>;
  locale: SupportedLanguageCode;
}) {
  const { recipientWaId, body } = approval.payload;
  if (typeof recipientWaId !== 'string' || typeof body !== 'string') return null;
  return (
    <div className="space-y-2 rounded-lg bg-[#FAFAF8] p-3 text-sm">
      <p>
        {MESSAGE_REVIEW[locale].to}{' '}
        <bdi dir="ltr" className="font-semibold">
          +{recipientWaId}
        </bdi>
      </p>
      <p dir="auto" className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {body}
      </p>
    </div>
  );
}
