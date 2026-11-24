import { GlobeIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { createPublicLinkForm, removePublicLinkForm } from './actions';
import { fmtDate } from './session';
import { ActionForm } from './ui';

export type PublicLinkView = { allowed: boolean; link: { createdAt: string; createdBy: string } | null };

/** Owners: the artifact's public link. Hidden unless the entity allows public links; the URL is shown once on creation. */
export function PublicLinkControls({ artifactId, state }: { artifactId: string; state: PublicLinkView }) {
  return (
    <>
      <div className="flex items-center gap-3 py-2">
        <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><GlobeIcon className="size-4" /></span>
        <div className="grid min-w-0 flex-1">
          <span className="font-medium">{state.link ? 'Anyone with the link can view' : 'Off'}</span>
          <span className="text-xs text-muted-foreground">
            {state.link ? `Created by ${state.link.createdBy} ${fmtDate(state.link.createdAt)} · latest version only, no comments` : 'No sign-in needed: only the latest version, no comments or history.'}
          </span>
        </div>
        {state.link && (
          <ActionForm action={removePublicLinkForm} confirm={{ title: 'Turn off the public link?', description: 'The link stops working right away.', action: 'Turn off' }}>
            <input type="hidden" name="artifactId" value={artifactId} />
            <Button variant="ghost" size="sm" className="text-destructive" type="submit">Turn off</Button>
          </ActionForm>
        )}
      </div>
      <ActionForm
        action={createPublicLinkForm}
        className="grid grid-cols-[minmax(0,1fr)]"
        {...(state.link && { confirm: { title: 'Create a new public link?', description: 'The current link stops working.', action: 'Create new link', safe: true } })}
      >
        <input type="hidden" name="artifactId" value={artifactId} />
        <div><Button type="submit" variant="outline" size="sm">{state.link ? 'New link' : 'Create public link'}</Button></div>
      </ActionForm>
    </>
  );
}
