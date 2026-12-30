import * as Sharing from 'expo-sharing';
import { openBrowserAsync } from 'expo-web-browser';
import { Linking } from 'react-native';
import type { AppMessage } from '@stellar-whatsapp/nearby';
import { openApproval } from '../approval';
import { clearExports, newExport } from '../files';
import { t } from '../words/spoken';
import { placeOf } from './rules';

/** Opens what the page asked for, and settles with what the page should do once it is closed. */
export async function leave(origin: string, address: string): Promise<AppMessage | null> {
  const place = placeOf(origin, address);
  switch (place?.kind) {
    case 'approval':
      await openApproval(place.url);
      return 'returned';
    case 'site':
      await openBrowserAsync(place.url);
      return 'refresh';
    case 'chat':
      await Linking.openURL(place.url);
  }
  return null;
}

let sharingHistory = false;

export async function shareHistory(csv: string) {
  if (sharingHistory) return;
  sharingHistory = true;
  try {
    const file = newExport(`${t.historyFile}.csv`);
    // Excel needs the mark at the start to read accents, and reading the answer can drop it.
    file.write('\uFEFF' + csv.replace(/^\uFEFF/, ''));
    await Sharing.shareAsync(file.uri, {
      mimeType: 'text/csv',
      UTI: 'public.comma-separated-values-text',
      dialogTitle: t.historyFile,
    });
  } finally {
    sharingHistory = false;
    clearExports();
  }
}
