'use client';

import { useRef, useState, type ReactNode, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { LinkIcon, XIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { ActionState } from '../actions';
import { ActionForm } from '../ui';

type ServerAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;
const REMOVE = '__remove__';
const cap = (r: string) => r[0].toUpperCase() + r.slice(1);

/** The share dialog over an artifact/project page (intercepted /share route). Closing goes back to the page underneath. */
export function ShareDialogFrame({ title, description, children, footer }: { title: string; description: ReactNode; children: ReactNode; footer: ReactNode }) {
  const router = useRouter();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) router.back(); }}>
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-2rem))] max-w-xl flex-col gap-0 p-0">
        <div className="flex items-start justify-between gap-4 px-6 pt-5">
          <div className="grid gap-1">
            <DialogTitle className="text-lg">Share “{title}”</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </div>
          <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={() => router.back()}><XIcon /></Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">{children}</div>
        <div className="flex items-center justify-between gap-2 border-t px-6 py-4">
          {footer}
          <Button onClick={() => router.back()}>Done</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CopyLinkButton({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  // The dialog can close within the 2 s: clear the timer on unmount (and restart it on a second click).
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    <Button
      type="button"
      variant="outline"
      className={cn('rounded-full', copied && 'border-green-300 bg-green-50 text-green-800 hover:bg-green-50 dark:border-green-800 dark:bg-green-950 dark:text-green-200')}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 2000);
        } catch {
          toast.error('Copy failed. Your browser blocked clipboard access (it needs HTTPS).');
        }
      }}
    >
      <LinkIcon />{copied ? 'Link copied' : 'Copy link'}
    </Button>
  );
}

/**
 * A role dropdown that saves as soon as a role is picked; its last option removes access (after a confirmation).
 * A Radix Select, not a native one: native selects fire `change` on every arrow key in some browsers, which
 * would save each role passed. It always shows the role the server last returned (`role`): a refused save
 * leaves it unchanged, a saved one comes back through the page refresh. `fields` are the hidden inputs both
 * actions need (e.g. type/id/email/userId, or grantId).
 */
export function AutoRoleSelect({ role, roles, label, fields, save, remove, confirm }: {
  role: string;
  roles: readonly string[];
  label: string;
  fields: Record<string, string>;
  save: ServerAction;
  remove: ServerAction;
  confirm: { title: string; description?: string };
}) {
  const roleInput = useRef<HTMLInputElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const hidden = Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
  const pick = (v: string) => {
    if (v === REMOVE) return removeButton.current?.click();
    if (v === role || !roleInput.current) return;
    roleInput.current.value = v;
    roleInput.current.form?.requestSubmit();
  };
  return (
    <div className="flex items-center">
      <ActionForm action={save}>
        {hidden}
        <input ref={roleInput} type="hidden" name="role" defaultValue={role} />
        <Select value={role} onValueChange={pick}>
          <SelectTrigger size="sm" className="w-auto border-0 bg-transparent shadow-none hover:bg-accent" aria-label={label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {roles.map((r) => <SelectItem key={r} value={r}>{cap(r)}</SelectItem>)}
            <SelectSeparator />
            <SelectItem value={REMOVE} className="text-destructive focus:text-destructive">Remove access</SelectItem>
          </SelectContent>
        </Select>
      </ActionForm>
      <ActionForm action={remove} confirm={{ ...confirm, action: 'Remove' }}>
        {hidden}
        <button ref={removeButton} type="submit" hidden>Remove</button>
      </ActionForm>
    </div>
  );
}

/** "+ Add a Google group" that unfolds into the add form. */
export function Reveal({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return open ? <>{children}</> : (
    <Button type="button" variant="link" className="h-8 px-0" onClick={() => setOpen(true)}>{label}</Button>
  );
}
