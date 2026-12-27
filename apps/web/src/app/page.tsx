import { cookies, headers } from 'next/headers';
import { DeskConnect } from '@/components/desk-connect';
import { WorkspaceShell } from '@/components/workspace-shell';
import { signedDeskRequest } from '@/lib/desk-session';
import { deskSnapshot } from '@/lib/desk-snapshot';
import { PASILLO_LOCALE_COOKIE, resolveServerWebLocale } from '@/lib/locale';
import { workerConfig } from '@/lib/runtime';
import { site } from '@/lib/site';

export const dynamic = 'force-dynamic';

interface HomePageProps {
  readonly searchParams: Promise<{ readonly lang?: string | string[] }>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const [query, cookieStore, headerStore, config] = await Promise.all([
    searchParams,
    cookies(),
    headers(),
    workerConfig(),
  ]);
  const { language } = resolveServerWebLocale({
    searchParamLang: query.lang,
    cookieLang: cookieStore.get(PASILLO_LOCALE_COOKIE)?.value,
    acceptLanguage: headerStore.get('accept-language'),
  });
  const connect = (state: 'signed-out' | 'denied' | 'unavailable') => (
    <DeskConnect language={language} state={state} number={config?.number} />
  );
  if (!config?.secret) return connect('unavailable');
  const host = headerStore.get('host');
  const local = host && /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host);
  const hostOrigin =
    (local && headerStore.get('x-forwarded-proto') !== 'https' ? 'http://' : 'https://') + host;
  const appOrigin =
    host && /^[a-z\d.-]+(:\d+)?$/i.test(host) && URL.canParse(hostOrigin)
      ? new URL(hostOrigin).origin
      : site.origin;
  const request = new Request(appOrigin, { headers: { cookie: headerStore.get('cookie') ?? '' } });
  const response = await signedDeskRequest(request, '/v1/desk');
  if (!response.ok)
    return connect(
      response.status === 401 ? 'signed-out' : response.status === 403 ? 'denied' : 'unavailable'
    );
  const data = deskSnapshot.safeParse(await response.json().catch(() => null));
  if (!data.success) return connect('unavailable');
  return (
    <WorkspaceShell
      whatsappNumber={config.number}
      initialDesk={data.data}
      initialMcpUrl={config.mcpUrl}
      initialAppUrl={appOrigin}
      initialLocale={language}
    />
  );
}
