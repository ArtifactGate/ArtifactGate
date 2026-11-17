import type { Metadata } from 'next';
import { optionalUser } from '@/web/session';
import './globals.css';
import Link from 'next/link';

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
    <html lang="en">
      <body>
        <header className="topbar">
          <div className="topbar-inner">
            <Link href="/" className="brand"><span className="brand-mark" aria-hidden />ArtifactGate</Link>
            {user && (
              <>
                <nav className="nav" aria-label="Main">
                  <Link href="/">Home</Link>
                  <Link href="/library">Library</Link>
                  {user.isInstanceAdmin && <Link href="/admin">Admin</Link>}
                </nav>
                <div className="who">
                  <Link className="email" href="/settings/accounts" title="Account settings" aria-label={`Account settings (${user.email})`}>{user.email}</Link>
                  <form action="/auth/logout" method="post"><button className="btn btn-sm btn-ghost" type="submit">Sign out</button></form>
                </div>
              </>
            )}
          </div>
        </header>
        {children}
      </body>
    </html>
  );
}
