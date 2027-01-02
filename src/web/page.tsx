import Link from 'next/link';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

/** Page shell: centered content column. */
export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <main className={cn('mx-auto grid w-full max-w-5xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 md:py-10', className)}>{children}</main>;
}

export type Crumb = { href?: string; label: string };

export function PageHeader({ crumbs, title, description, actions, children }: {
  crumbs?: Crumb[];
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Rendered under the header row (e.g. tabs). */
  children?: ReactNode;
}) {
  return (
    <header className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="grid min-w-0 gap-1">
          {crumbs && <Breadcrumbs items={crumbs} />}
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      {items.map((c, i) => (
        <span key={i} className="flex items-center gap-1.5">
          {i > 0 && <span aria-hidden>/</span>}
          {c.href ? <Link href={c.href} className="hover:text-foreground max-sm:max-w-48 max-sm:truncate">{c.label}</Link> : <span className="text-foreground max-sm:max-w-48 max-sm:truncate">{c.label}</span>}
        </span>
      ))}
    </nav>
  );
}

/** A titled card. `flush` removes body padding (for tables and lists that run edge to edge). */
export function Section({ title, description, action, stackAction, footer, flush, flushFooter, children, className, id }: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  /** Phones: put a wide action (a form, a long button) under the title instead of beside it. */
  stackAction?: boolean;
  footer?: ReactNode;
  children: ReactNode;
  flush?: boolean;
  flushFooter?: boolean;
  className?: string;
  id?: string;
}) {
  return (
    <Card className={cn('gap-0 py-0', className)} id={id}>
      <CardHeader className={cn('border-b py-3.5 [.border-b]:pb-3.5', stackAction && 'max-sm:flex max-sm:flex-col')}>
        <CardTitle className="text-sm font-semibold">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction className={cn(stackAction && 'max-sm:mt-2 max-sm:w-full')}>{action}</CardAction>}
      </CardHeader>
      <div data-slot="card-body" className="flex min-w-0 flex-1 flex-col">
        <CardContent className={cn('flex-1', flush ? 'px-0' : 'py-4')}>{children}</CardContent>
        {footer && <div className={cn('border-t', !flushFooter && 'px-(--card-spacing) py-4')}>{footer}</div>}
      </div>
    </Card>
  );
}

/** Two-column grid where peer Section cards share identical outer height and aligned header dividers. */
export function SectionGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'grid gap-6 md:grid-cols-2 md:[&>[data-slot=card]]:row-span-2 md:[&>[data-slot=card]]:grid md:[&>[data-slot=card]]:grid-rows-subgrid md:[&>[data-slot=card]]:gap-y-0',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="flex min-h-24 items-center justify-center px-(--card-spacing) py-8 text-center text-sm text-muted-foreground">{children}</p>;
}

/** Rows separated by hairlines, for short lists inside a flush Section. */
export function RowList({ children }: { children: ReactNode }) {
  return <ul className="divide-y">{children}</ul>;
}

export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <li className={cn('flex flex-wrap items-center justify-between gap-3 px-(--card-spacing) py-3', className)}>{children}</li>;
}

/** Label above control, optional hint below. */
export function Field({ label, htmlFor, hint, children, className }: {
  label: string;
  htmlFor: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('grid gap-2', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Link-based tabs (each tab is its own URL). */
export function LinkTabs({ items, active, label }: { items: { key: string; href: string; label: string; count?: number }[]; active: string; label: string }) {
  return (
    <nav aria-label={label} className="flex gap-1 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {items.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === active ? 'page' : undefined}
          className={cn(
            '-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground',
            'aria-[current=page]:border-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground',
          )}
        >
          {t.label}
          {t.count !== undefined && <Badge variant="secondary" className="h-5 min-w-5 px-1.5 tabular-nums">{t.count}</Badge>}
        </Link>
      ))}
    </nav>
  );
}

export function AccountSettingsHeader({ active, user }: { active: 'accounts' | 'password' | 'tokens'; user: { name: string; email: string } }) {
  return (
    <PageHeader title="Account settings" description={`Signed in as ${user.name} (${user.email}).`}>
      <LinkTabs
        label="Account settings"
        active={active}
        items={[
          { key: 'accounts', href: '/settings/accounts', label: 'Linked accounts' },
          { key: 'password', href: '/settings/password', label: 'Password' },
          { key: 'tokens', href: '/settings/tokens', label: 'API tokens' },
        ]}
      />
    </PageHeader>
  );
}

export const roleBadge = (role: string) => <Badge variant={role === 'owner' || role === 'admin' ? 'default' : 'secondary'}>{role}</Badge>;

/** Centered single-card layout for sign-in and invite pages. */
export function AuthCard({ title, description, children }: { title: string; description: ReactNode; children: ReactNode }) {
  return (
    <main className="flex min-h-[calc(100dvh-3.5rem)] items-center justify-center px-4 py-10">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-xl font-semibold tracking-tight">{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">{children}</CardContent>
      </Card>
    </main>
  );
}

/** Tabs on the entity settings pages. */
export function EntitySettingsTabs({ slug, active }: { slug: string; active: 'settings' | 'activity' }) {
  return (
    <LinkTabs
      label="Entity settings"
      active={active}
      items={[{ key: 'settings', href: `/e/${slug}/settings`, label: 'Members & settings' }, { key: 'activity', href: `/e/${slug}/settings/activity`, label: 'Activity' }]}
    />
  );
}
