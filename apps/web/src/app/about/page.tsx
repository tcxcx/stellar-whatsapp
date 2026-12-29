import {
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Fingerprint,
  Globe,
  Magnet,
  Play,
  Plus,
  Wallet,
} from 'lucide-react';
import { Navigation } from './interactions';
import { HeroDemo, LaunchSections, PasilloMark, PreviewFilm } from '@stellar-whatsapp/ui/landing';
import {
  landingCopy as copy,
  getLocaleBundle,
  LOCALE_CATALOG,
  SUPPORTED_LANGUAGE_CODES,
} from '@stellar-whatsapp/i18n';
import type { Metadata } from 'next';
import { aboutUrl, languages, overview, site, whatsappEntry } from '@/lib/site';
import styles from './page.module.css';

type Props = { searchParams: Promise<{ lang?: string | string[] }> };

async function publicContent({ searchParams }: Props) {
  const { lang } = await searchParams;
  const locale = getLocaleBundle(Array.isArray(lang) ? lang[0] : lang, 'en');
  return { ...overview[locale.language], ...locale, url: aboutUrl(locale.language) };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { title, description, url, locale } = await publicContent(props);
  const name = `Pasillo · ${title}`;
  const image = {
    url: new URL('/brand/share.png', site).href,
    width: 1200,
    height: 630,
    alt: 'Pasillo',
  };
  return {
    title: name,
    description,
    robots: { index: true, follow: true },
    alternates: { canonical: url, languages },
    openGraph: {
      type: 'website',
      siteName: 'Pasillo',
      url,
      title: name,
      description,
      locale: locale.replace('-', '_'),
      images: [image],
    },
    twitter: { card: 'summary_large_image', title: name, description, images: [image] },
  };
}

export default async function AboutPage(props: Props) {
  const { language, dir, messages, description, title, url } = await publicContent(props);
  const website = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: `Pasillo · ${title}`,
    url,
    description,
    inLanguage: language,
    about: {
      '@type': 'SoftwareApplication',
      name: 'Pasillo',
      applicationCategory: 'FinanceApplication',
      image: new URL('/brand/share.png', site).href,
    },
  };
  const t = copy[language];
  const entry = whatsappEntry(language);
  const { whatsapp: wa } = messages;
  const logo = (
    <a href="#top" className={styles.logo}>
      <PasilloMark />
    </a>
  );
  const start = (
    <a className={styles.start} href={entry.send.href} rel="noreferrer">
      <WhatsApp />
      {t.start}
    </a>
  );
  const faq = <a href="#faq">{t.help}</a>;
  const links = (
    <>
      <a href="#guide">{t.how}</a>
      <a href="#security">{t.security}</a>
      {faq}
    </>
  );
  return (
    <main className={styles.about} lang={language} dir={dir} id="top">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(website).replace(/</g, '\\u003c') }}
      />
      <Navigation label={t.menu} brand={logo} action={start}>
        <details name="pasillo-nav">
          <summary aria-label={t.language}>
            <span dir="ltr">{language.toUpperCase()}</span>
            <Globe size={18} />
            <ChevronDown size={16} />
          </summary>
          <div className={styles.popup}>
            {SUPPORTED_LANGUAGE_CODES.map((code) => (
              <a
                key={code}
                href={aboutUrl(code).replace(site.origin, '')}
                lang={code}
                hrefLang={code}
                aria-current={language === code ? 'page' : undefined}
              >
                {LOCALE_CATALOG[code].nativeName}
                {language === code && <Check size={16} />}
              </a>
            ))}
          </div>
        </details>
        <details name="pasillo-nav">
          <summary>
            {t.wallet}
            <ChevronDown size={16} />
          </summary>
          <div className={styles.popup}>
            <a href={entry.send.href} rel="noreferrer">
              <ArrowUpRight />
              {wa.menu.rowSendTitle}
            </a>
            <a href="#balance">
              <Wallet />
              {wa.menu.rowBalanceTitle}
            </a>
            <a href="#exchange">
              <ArrowLeftRight />
              {wa.menu.rowFxTitle}
            </a>
            <a href="#magnetic">
              <Magnet />
              {t.magnetic.title}
            </a>
            <a href="#trailer">
              <Play />
              {t.trailer.title}
            </a>
          </div>
        </details>
        {links}
      </Navigation>
      <section className={styles.hero}>
        <img className={styles.photo} src="/brand/evening.webp" fetchPriority="high" alt="" />
        <div className={styles.content}>
          <div className={styles.pitch}>
            <h1>
              {t.headline[0]}
              <br />
              <span>
                <Branded text={t.headline[1]} />
              </span>
            </h1>
            <p>{t.intro}</p>
            <div className={styles.heroActions}>
              {start}
              <a className={styles.watch} href="#trailer">
                <Play size={15} fill="currentColor" />
                {t.watch}
              </a>
            </div>
          </div>
          <div id="message" className={styles.message}>
            <HeroDemo key={language} copy={t} draft={entry.send.text} />
          </div>
        </div>
      </section>
      <section className={styles.guide} id="guide">
        <div className={styles.content}>
          <div className={styles.explain}>
            <h2>{t.guide}</h2>
            <ol>
              {t.steps.map(([step, body], i) => (
                <li key={step}>
                  <span>{i + 1}</span>
                  <div>
                    <h3>
                      <Branded text={step} />
                    </h3>
                    <p>
                      <Branded text={body} />
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <figure>
            <PreviewFilm
              key={language}
              className={styles.film!}
              src={'/brand/first-' + language + '.mp4'}
              poster={'/brand/first-' + language + '.png'}
              play={t.play}
              pause={t.pause}
              label={[
                entry.send.text,
                wa.onboardingCardTitle,
                wa.onboardingCardBody,
                wa.ctaFooter,
                wa.onboardingActionLabel,
              ].join(' ')}
            />
            <figcaption>{t.first}</figcaption>
          </figure>
        </div>
      </section>
      <div className={styles.launch}>
        <LaunchSections key={language} copy={t} media="/brand" />
      </div>
      <section className={styles.security} id="security">
        <div className={styles.content}>
          <div>
            <Fingerprint size={54} strokeWidth={1.4} aria-hidden="true" />
            <h2>{t.safetyTitle}</h2>
            <p>
              <Branded text={t.safety} />
            </p>
          </div>
        </div>
      </section>
      <section className={styles.faq} id="faq">
        <div className={styles.content}>
          <h2>{t.help}</h2>
          <div>
            {Object.entries(t.questions).map(([topic, [question, answer]]) => (
              <details key={topic} id={topic}>
                <summary>
                  <span>
                    <Branded text={question} />
                  </span>
                  <Plus aria-hidden="true" />
                </summary>
                <p>
                  <Branded text={answer} />
                </p>
                {(topic === 'balance' || topic === 'exchange') && (
                  <a href={entry.menu.href} rel="noreferrer">
                    <span>
                      <Branded text={t.openMenu} />
                    </span>
                  </a>
                )}
              </details>
            ))}
          </div>
        </div>
      </section>
      <footer className={styles.footer}>
        <div className={styles.content}>
          {logo}
          {links}
          {start}
        </div>
      </footer>
    </main>
  );
}

function Branded({ text }: { text: string }) {
  return text.split(/(WhatsApp|واتساب)/g).map((word, i) =>
    i % 2 ? (
      <bdi dir="ltr" className={styles.network} key={i}>
        <WhatsApp />
        {word}
      </bdi>
    ) : (
      word
    )
  );
}

function WhatsApp() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
    </svg>
  );
}
