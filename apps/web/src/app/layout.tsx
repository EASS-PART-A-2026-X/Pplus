import '@fontsource/ibm-plex-sans-hebrew/400.css';
import '@fontsource/ibm-plex-sans-hebrew/500.css';
import '@fontsource/ibm-plex-sans-hebrew/600.css';
import '@fontsource/frank-ruhl-libre/700.css';
import './globals.css';

import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { A11yMenu } from '@/components/a11y-menu';
import { WhatsAppButton } from '@/components/floating';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { site, siteUrl } from '@/content/site';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: `${site.name} | יצרן שקיות וגלילי פוליאתילן`, template: `%s | ${site.name}` },
  description: `${site.legalName}: ייצור ושיווק שקיות אשפה, שקיות לצואת כלבים, שקיות למזון ויריעות פוליאתילן. מאז ${site.foundedYear}, ISO 9001:2015, בכל מידה ועובי, אספקה לכל הארץ.`,
  alternates: { canonical: '/' },
  openGraph: { type: 'website', locale: 'he_IL', siteName: site.name },
  icons: { icon: '/favicon.svg' },
};

export const viewport: Viewport = { themeColor: '#ffffff', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  const org = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: site.name,
    legalName: site.legalName,
    url: siteUrl,
    foundingDate: String(site.foundedYear),
    telephone: site.phone,
    email: site.email,
    address: { '@type': 'PostalAddress', streetAddress: 'דרך הים 9', addressLocality: 'כפר סבא', addressCountry: 'IL' },
  };

  return (
    <html lang="he" dir="rtl">
      {/* suppressHydrationWarning: browser extensions (Grammarly and others) add attributes to <body>. */}
      <body className="flex min-h-dvh flex-col" suppressHydrationWarning>
        <a href="#main" className="btn btn-primary sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-3 focus:z-50">
          דלג לתוכן
        </a>
        {/* First in the tab order, so keyboard and screen-reader users reach it immediately. */}
        <A11yMenu />
        <Header />
        <main id="main" className="flex-1">
          {children}
        </main>
        <Footer />
        <WhatsAppButton />
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(org) }} />
      </body>
    </html>
  );
}
