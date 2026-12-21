'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { clearAllDrafts } from './viewer/drafts';
import { ChevronDownIcon, CircleUserIcon, LogOutIcon, SettingsIcon, ShieldIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { ThemeMenuItems } from './theme';

export function NavLinks() {
  const path = usePathname();
  const links = [
    { href: '/', label: 'Home', active: path === '/' || path.startsWith('/e/') },
    { href: '/library', label: 'Library', active: path.startsWith('/library') },
  ];
  return (
    <nav aria-label="Main" className="flex items-center gap-1">
      {links.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          aria-current={l.active ? 'page' : undefined}
          className={cn(
            'rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
            l.active && 'text-foreground font-medium',
          )}
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}

/** Email in the top right opens the account menu (Account settings, Admin for instance admins, Sign out). */
export function UserMenu({ email, name, isAdmin }: { email: string; name: string; isAdmin: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="min-w-0 max-w-56 text-muted-foreground" aria-label={`Account menu (${email})`}>
          {/* Phones: an icon (the email is in the menu header); wider screens: the email. */}
          <CircleUserIcon className="sm:hidden" aria-hidden="true" />
          <span className="hidden truncate sm:inline">{email}</span>
          <ChevronDownIcon className="hidden sm:block" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="grid font-normal">
          <span className="truncate font-medium">{name}</span>
          <span className="truncate text-xs text-muted-foreground">{email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/settings/accounts"><SettingsIcon />Account settings</Link>
        </DropdownMenuItem>
        {isAdmin && (
          <DropdownMenuItem asChild>
            <Link href="/admin"><ShieldIcon />Admin</Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <ThemeMenuItems />
        <DropdownMenuSeparator />
        <form action="/auth/logout" method="post" onSubmit={clearAllDrafts /* unsent comments don't outlive the session */}>
          <DropdownMenuItem asChild>
            <button type="submit" className="w-full"><LogOutIcon />Sign out</button>
          </DropdownMenuItem>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
