import Image from 'next/image';
import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import { Geist, Geist_Mono } from 'next/font/google';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { listEntities } from '@/domain/entities';
import { cn } from '@/lib/utils';
import { getCtx } from '@/runtime';
import { OmniSearch } from '@/web/omni-search';
import { currentActor, optionalUser } from '@/web/session';
import { NavLinks, UserMenu } from '@/web/topbar';
import { ThemeProvider } from '@/web/theme';
import './globals.css';

// next/font downloads these at build time and serves them from this app (no runtime Google request).
const geist = Geist({ subsets: ['latin'], variable: '--font-geist-sans' });
const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono' });

export const metadata: Metadata = {
  title: { default: 'ArtifactGate', template: '%s · ArtifactGate' },
  description: 'Self-hosted artifacts shared by coding agents.',
};

export const viewport: Viewport = {
  colorScheme: 'light dark',
};

// Every page here depends on the session cookie: render per request and block on it
// (also opts the app out of static-shell validation, which a cookie-gated app can't satisfy).
export const instant = false;

export default async function RootLayout({ children }: LayoutProps<'/'>) {
  const user = await optionalUser();
  const entities = user ? (await listEntities(await getCtx(), currentActor(user))).map(({ slug, name }) => ({ slug, name })) : [];
  return (
    <html lang="en" className={cn('font-sans', geist.variable, geistMono.variable)} suppressHydrationWarning /* data-theme is set before hydration */>
      <body className="min-h-dvh">
        <ThemeProvider>
        <TooltipProvider>
          <header className="sticky top-0 z-40 border-b bg-background/80 backdrop-blur">
            <div className="mx-auto flex h-14 max-w-5xl items-center gap-2 px-4 sm:gap-4">
              <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold tracking-tight" aria-label="ArtifactGate home">
                <Image src="/logo.svg" alt="" width={24} height={24} className="size-6" priority />
                {/* Phones: the logo alone, so the nav, search and account menu fit in 375 px. */}
                <span className="hidden sm:inline">ArtifactGate</span>
              </Link>
              {user && (
                <>
                  <NavLinks />
                  <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">
                    <OmniSearch entities={entities} isAdmin={user.isInstanceAdmin} />
                    <UserMenu email={user.email} name={user.name} isAdmin={user.isInstanceAdmin} />
                  </div>
                </>
              )}
            </div>
          </header>
          {children}
          <Toaster richColors position="bottom-right" />
        </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
