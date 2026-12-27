import type { ToolUiSpecInput } from '@stellar-whatsapp/intelligence';
import {
  buildQuoteCardUiSpec,
  buildReceiptCardUiSpec,
  buildTransferTimelineUiSpec,
} from '@stellar-whatsapp/ui/mcp-app-html';

export function buildToolUiSpec(input: ToolUiSpecInput) {
  switch (input.kind) {
    case 'quote_card':
      return buildQuoteCardUiSpec(input);
    case 'transfer_timeline':
      return buildTransferTimelineUiSpec(input);
    case 'receipt_card':
      return buildReceiptCardUiSpec(input);
  }
}
