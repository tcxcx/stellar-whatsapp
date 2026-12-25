import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { PASILLO_LOCALE_COOKIE, resolveServerWebLocale } from '@/lib/locale';
import './globals.css';

async function getLayoutLocaleBundle() {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  return resolveServerWebLocale({
    cookieLang: cookieStore.get(PASILLO_LOCALE_COOKIE)?.value,
    acceptLanguage: headerStore.get('accept-language'),
  });
}

export async function generateMetadata(): Promise<Metadata> {
  const bundle = await getLayoutLocaleBundle();
  return {
    title: bundle.messages.web.metaTitle,
    description: bundle.messages.web.metaDescription,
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
