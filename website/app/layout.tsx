import localFont from 'next/font/local';
import type { Metadata } from 'next';
import { Provider } from '@/components/provider';
import { siteUrl } from '@/lib/shared';
import './global.css';

const plex = localFont({
  src: '../public/docs/assets/fonts/ibm-plex-sans-latin-wght-normal.woff2',
  weight: '100 900',
  display: 'swap',
  variable: '--font-plex',
  fallback: ['Avenir Next', 'Segoe UI', 'sans-serif'],
});

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: 'Worthnook', template: '%s | Worthnook' },
  description:
    'A self-hosted household budget. Plan every rupee, log spending in one line, and keep the ledger on your own server.',
  icons: { icon: '/docs/assets/brand/favicon.png' },
};

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={`${plex.className} ${plex.variable}`} suppressHydrationWarning>
      <body className="flex flex-col min-h-screen">
        <Provider>{children}</Provider>
      </body>
    </html>
  );
}
