import Link from 'next/link';

/** Plain link tabs (server-rendered; the active one gets aria-current). */
export function Tabs({ items, active, label }: { items: { key: string; href: string; label: string; count?: number }[]; active: string; label: string }) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((t) => (
        <Link key={t.key} href={t.href} className="tab" aria-current={t.key === active ? 'page' : undefined}>
          {t.label}{t.count !== undefined && <span className="tab-count">{t.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

export function AccountSettingsHeader({ active, user }: { active: 'accounts' | 'tokens'; user: { name: string; email: string } }) {
  return (
    <div className="page-head page-head-tabs">
      <div>
        <h1>Account settings</h1>
        <p className="sub">Signed in as {user.name} ({user.email}).</p>
      </div>
      <Tabs
        label="Account settings"
        active={active}
        items={[{ key: 'accounts', href: '/settings/accounts', label: 'Linked accounts' }, { key: 'tokens', href: '/settings/tokens', label: 'API tokens' }]}
      />
    </div>
  );
}
