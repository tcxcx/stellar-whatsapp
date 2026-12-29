import { randomUUID } from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';

/** The approval page comes back here once it is done, which closes the sheet. */
const RETURN_URL = 'pasillo://nearby';
export const newKey = () => randomUUID();

/** Shows the approval page, where a passkey decides. Settles when the sheet is gone. */
export async function openApproval(approvalUrl: string) {
  const url = new URL(approvalUrl);
  url.searchParams.set('return', 'app');
  await WebBrowser.openAuthSessionAsync(url.toString(), RETURN_URL).catch(() => {});
}
