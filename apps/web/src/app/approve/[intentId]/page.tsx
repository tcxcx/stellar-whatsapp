import { cookies, headers } from 'next/headers';
import { OneTapApproveSheet } from '@/components/one-tap-approve';
import { PASILLO_LOCALE_COOKIE, resolveServerWebLocale } from '@/lib/locale';
import { workerConfig } from '@/lib/runtime';

export const dynamic = 'force-dynamic';

interface ApprovePageProps {
  readonly params: Promise<{ intentId: string }>;
  readonly searchParams: Promise<{ token?: string | string[]; lang?: string | string[] }>;
}

export default async function ApprovePage({ params, searchParams }: ApprovePageProps) {
  const [{ intentId }, query, cookieStore, headerStore, config] = await Promise.all([
    params,
    searchParams,
    cookies(),
    headers(),
    workerConfig(),
  ]);

  const localeBundle = resolveServerWebLocale({
    searchParamLang: query.lang,
    cookieLang: cookieStore.get(PASILLO_LOCALE_COOKIE)?.value,
    acceptLanguage: headerStore.get('accept-language'),
  });

  return (
    <OneTapApproveSheet
      intentId={intentId}
      token={typeof query.token === 'string' ? query.token : ''}
      number={config?.number}
      initialLocale={localeBundle.language}
    />
  );
}
