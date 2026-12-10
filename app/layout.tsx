import type { Metadata } from 'next';
import { Manrope } from 'next/font/google';
import { connection } from 'next/server';
import { cookies } from 'next/headers';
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
  // `ev_theme` is shared across *.empowered.vote, so a scheme chosen in another EV app carries
  // here. Dark is the default, as in Civic Spaces: only an explicit 'light' opts out. Set
  // server-side so there is no flash and no inline script for the CSP to allow.
  const dark = (await cookies()).get('ev_theme')?.value !== 'light';
  return (
    <html lang="en" className={dark ? `${manrope.variable} dark` : manrope.variable}>
      <body className="font-sans bg-white text-slate-900 antialiased">
        <SessionProvider>{children}</SessionProvider>
      </body>
    </html>
  );
}
