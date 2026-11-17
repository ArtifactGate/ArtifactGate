import Image from 'next/image';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Geist, Geist_Mono } from 'next/font/google';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { optionalUser } from '@/web/session';
import { NavLinks, UserMenu } from '@/web/topbar';
import './globals.css';

// next/font downloads these at build time and serves them from this app (no runtime Google request).
const geist = Geist({ subsets: ['latin'], variable: '--font-sans' });
const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-mono' });

export const metadata: Metadata = {
  title: { default: 'ArtifactGate', template: '%s · ArtifactGate' },
  description: 'Self-hosted artifacts shared by coding agents.',
};

// Every page here depends on the session cookie: render per request and block on it
// (also opts the app out of static-shell validation, which a cookie-gated app can't satisfy).
export const instant = false;

export default async function RootLayout({ children }: LayoutProps<'/'>) {
  const user = await optionalUser();
  return (
    <html lang="en" className={cn('font-sans', geist.variable, geistMono.variable)}>
      <body className="min-h-dvh">
        <TooltipProvider>
          <header className="sticky top-0 z-40 border-b bg-background/80 backdrop-blur">
            <div className="mx-auto flex h-14 max-w-5xl items-center gap-4 px-4">
              <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
                <Image src="/logo.svg" alt="" width={24} height={24} className="size-6" priority />
                ArtifactGate
              </Link>
              {user && (
                <>
                  <NavLinks />
                  <div className="ml-auto">
                    <UserMenu email={user.email} name={user.name} isAdmin={user.isInstanceAdmin} />
                  </div>
                </>
              )}
            </div>
          </header>
          {children}
          <Toaster richColors position="bottom-right" />
        </TooltipProvider>
      </body>
    </html>
  );
}
