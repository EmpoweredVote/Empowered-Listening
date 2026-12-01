import type { Metadata } from 'next';
import { Manrope } from 'next/font/google';
import { connection } from 'next/server';
import { SessionProvider } from '@/components/auth/SessionProvider';
import { assertBypassSafe } from '@/lib/auth/bypass';
import './globals.css';

assertBypassSafe();

const manrope = Manrope({ subsets: ['latin'], display: 'swap', variable: '--font-manrope' });

export const metadata: Metadata = {
  title: 'Empowered Listening',
  description: 'Structured civic debate infrastructure for Empowered Vote.',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Render every page per request (security audit F6-03). The script CSP in middleware.ts
  // carries a fresh nonce, and Next can stamp it on its inline scripts only while rendering a
  // request; a page prerendered at build time has no nonce, so its scripts would be blocked.
  await connection();
  return (
    <html lang="en" className={manrope.variable}>
      <body className="font-manrope bg-white text-slate-900 antialiased">
        <SessionProvider>{children}</SessionProvider>
      </body>
    </html>
  );
}
