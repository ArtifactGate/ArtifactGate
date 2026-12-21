import { GlobeIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { PublicLinkState } from '@/domain/public-links';
import { createPublicLinkForm, removePublicLinkForm } from '../actions';
import { fmtDate } from '../session';
import { ActionForm, CopyButton } from '../ui';

/** Owners see the section whenever the entity allows links (or one is still live); editors only when a link exists. */
export const showPublicLink = (s: PublicLinkState) => (s.canManage ? s.allowed || !!s.link : !!s.link);

/** The artifact's public link: editors and owners see and copy it, owners create, replace and remove it. */
export function PublicLinkControls({ artifactId, state }: { artifactId: string; state: PublicLinkState }) {
  const { link, canManage } = state;
  return (
    <>
      <div className="flex items-center gap-3 py-2">
        <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><GlobeIcon className="size-4" /></span>
        <div className="grid min-w-0 flex-1">
          <span className="font-medium">{link ? 'Anyone with the link can view' : 'Off'}</span>
          <span className="text-xs text-muted-foreground">
            {link ? `Created by ${link.createdBy} ${fmtDate(link.createdAt)} · latest version only, no comments` : 'No sign-in needed: only the latest version, no comments or history.'}
          </span>
        </div>
        {link && canManage && (
          <ActionForm action={removePublicLinkForm} confirm={{ title: 'Turn off the public link?', description: 'The link stops working right away.', action: 'Turn off' }}>
            <input type="hidden" name="artifactId" value={artifactId} />
            <Button variant="ghost" size="sm" className="text-destructive" type="submit">Turn off</Button>
          </ActionForm>
        )}
      </div>
      {link?.url && (
        <div className="flex min-w-0 items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5" aria-label="Public link">
          <code className="min-w-0 flex-1 truncate font-mono text-xs">{link.url}</code>
          <CopyButton text={link.url} />
        </div>
      )}
      {link && !link.url && (
        <p className="text-xs text-muted-foreground">
          This link was created before links were kept, so it can&apos;t be shown again.{canManage ? ' Create a new link to get one you can copy (the old one stops working).' : ' An owner can create a new one.'}
        </p>
      )}
      {canManage && (
        <ActionForm
          action={createPublicLinkForm}
          className="grid grid-cols-[minmax(0,1fr)]"
          {...(link && { confirm: { title: 'Create a new public link?', description: 'The current link stops working.', action: 'Create new link', safe: true } })}
        >
          <input type="hidden" name="artifactId" value={artifactId} />
          <div><Button type="submit" variant="outline" size="sm">{link ? 'New link' : 'Create public link'}</Button></div>
        </ActionForm>
      )}
    </>
  );
}
