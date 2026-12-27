import type { Metadata, Viewport } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { PASILLO_LOCALE_COOKIE, resolveServerWebLocale } from '@/lib/locale';
import { overview, site } from '@/lib/site';
import './globals.css';

async function getLayoutLocaleBundle() {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  return resolveServerWebLocale({
    cookieLang: cookieStore.get(PASILLO_LOCALE_COOKIE)?.value,
    acceptLanguage: headerStore.get('accept-language'),
  });
}

export const viewport: Viewport = { themeColor: '#05030D' };

export async function generateMetadata(): Promise<Metadata> {
  const { language } = await getLayoutLocaleBundle();
  return {
    metadataBase: site,
    applicationName: 'Pasillo',
    title: `Pasillo · ${overview[language].title}`,
    description: overview[language].description,
    robots: { index: false, follow: false, noarchive: true },
    icons: {
      icon: [
        { url: '/favicon.ico' },
        ...[16, 32, 48, 64].map((n) => ({
          url: `/favicon-${n}.png`,
          type: 'image/png',
          sizes: `${n}x${n}`,
        })),
      ],
      apple: { url: '/apple-touch-icon.png', type: 'image/png', sizes: '180x180' },
    },
  };
}

export default async function RootLayout({ children }: { readonly children: ReactNode }) {
  const bundle = await getLayoutLocaleBundle();
  return (
    <html lang={bundle.language} dir={bundle.dir} suppressHydrationWarning>
      <body className="min-h-screen bg-[#F7F6F3] text-[#141413] antialiased">{children}</body>
    </html>
  );
}
