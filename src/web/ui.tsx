'use client';

import { useActionState, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { CheckIcon, CopyIcon, Loader2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { ActionState } from './actions';

type ServerAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/**
 * A form bound to a server action. Errors and confirmations show as toasts; one-time secrets
 * (tokens, invite links) and config snippets render inline below the fields so they can be copied.
 * With `confirm`, submitting first opens a confirmation dialog.
 */
export function ActionForm({ action, children, className, confirm, onSuccess }: {
  action: ServerAction;
  children: ReactNode;
  className?: string;
  /** `safe`: the action destroys nothing (e.g. Make current), so its button isn't styled destructive. */
  confirm?: { title: string; description?: string; action: string; safe?: boolean };
  /** Called after a submission that returned no error. */
  onSuccess?: () => void;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  const [asking, setAsking] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);

  const done = useRef(onSuccess);
  useEffect(() => { done.current = onSuccess; }, [onSuccess]);
  const submitted = useRef(false);
  const toasted = useRef<ActionState>(null);
  useEffect(() => {
    // Effects re-run when a cached page is revealed again (Activity); toast each result only once.
    if (!state || toasted.current === state) return;
    toasted.current = state;
    if (state.error) toast.error(state.error);
    else if (state.ok) toast.success(state.ok);
  }, [state]);
  // One-time secrets must not survive navigation: Next keeps visited pages alive in a hidden <Activity>
  // and reveals them unchanged on Back. Hiding (or unmounting) runs this cleanup, which retires the result.
  const [retired, setRetired] = useState<ActionState>(null);
  useEffect(() => () => setRetired(state), [state]);
  useEffect(() => {
    // Fires once per completed submission (pending true -> false) without an error.
    if (pending) { submitted.current = true; return; }
    if (submitted.current) {
      submitted.current = false;
      if (!state?.error) done.current?.();
    }
  }, [pending, state]);

  return (
    <>
      <form
        ref={formRef}
        action={formAction}
        className={className}
        aria-busy={pending}
        onSubmit={confirm ? (e) => {
          if (confirmed.current) { confirmed.current = false; return; }
          e.preventDefault();
          setAsking(true);
        } : undefined}
      >
        <fieldset disabled={pending} className="contents">{children}</fieldset>
        {state && state !== retired && (state.secret || state.snippets) && <Secrets state={state} />}
      </form>
      {confirm && (
        <AlertDialog open={asking} onOpenChange={setAsking}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
              {confirm.description && <AlertDialogDescription>{confirm.description}</AlertDialogDescription>}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant={confirm.safe ? 'default' : 'destructive'}
                onClick={() => { confirmed.current = true; formRef.current?.requestSubmit(); }}
              >
                {confirm.action}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

function Secrets({ state }: { state: NonNullable<ActionState> }) {
  return (
    <div className="col-span-full mt-4 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3" role="status">
      {state.secret && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5" aria-label={state.secret.label}>
          <p className="text-sm text-muted-foreground">{state.secret.label}. Copy it now, it won&apos;t be shown again.</p>
          <div className="flex items-center gap-2 rounded-md border bg-muted/50 p-2">
            <code className="min-w-0 flex-1 truncate font-mono text-xs">{state.secret.value}</code>
            <CopyButton text={state.secret.value} />
          </div>
        </div>
      )}
      {state.snippets?.map((s) => (
        <div key={s.label} className="overflow-hidden rounded-md border">
          <div className="flex items-center justify-between border-b bg-muted/50 px-3 py-1.5">
            <span className="text-sm font-medium">{s.label}</span>
            <CopyButton text={s.code} />
          </div>
          <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">{s.code}</pre>
        </div>
      ))}
    </div>
  );
}

/**
 * Sign-in style form: the result shows inline above the fields (no toast), so the message stays put on a
 * single-card page. Inputs reset after each submission (React form actions), so passwords never linger.
 */
export function AuthForm({ action, children, className }: { action: ServerAction; children: ReactNode; className?: string }) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form action={formAction} className={cn('grid gap-3', className)} aria-busy={pending}>
      {state?.error && <Alert variant="destructive" role="alert"><AlertDescription>{state.error}</AlertDescription></Alert>}
      {state?.ok && <Alert role="status"><AlertDescription>{state.ok}</AlertDescription></Alert>}
      <fieldset disabled={pending} className="contents">{children}</fieldset>
    </form>
  );
}

/**
 * A text input that keeps what was typed across AuthForm submissions (React resets uncontrolled fields after a form
 * action). For non-secret fields only, like the sign-in email after a wrong password.
 */
export function KeepInput(props: Omit<ComponentProps<typeof Input>, 'value' | 'defaultValue' | 'onChange'>) {
  const [value, setValue] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  // Autofill can set the field without an input event: take the field's own value when the form is submitted.
  useEffect(() => {
    const form = ref.current?.form;
    const capture = () => ref.current && setValue(ref.current.value);
    form?.addEventListener('submit', capture, true);
    return () => form?.removeEventListener('submit', capture, true);
  }, []);
  return <Input {...props} ref={ref} value={value} onChange={(e) => setValue(e.target.value)} />;
}

export function CopyButton({ text, label = 'Copy', className }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          toast.error('Copy failed. Your browser blocked clipboard access (it needs HTTPS).');
        }
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      {copied ? 'Copied' : label}
    </Button>
  );
}

/** Select that posts with the surrounding form (Radix renders a hidden native select carrying `name`). */
export function FormSelect({ name, defaultValue, options, id, className, ariaLabel }: {
  name: string;
  defaultValue: string;
  options: { value: string; label: string }[];
  id?: string;
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <Select name={name} defaultValue={defaultValue}>
      <SelectTrigger id={id} className={cn('w-full', className)} aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/** Version picker for the viewer: navigates to ?v=N. */
export function VersionSelect({ current, versions, base }: { current: number; versions: { number: number; label: string }[]; base: string }) {
  const router = useRouter();
  return (
    <Select value={String(current)} onValueChange={(v) => router.push(`${base}?v=${v}`)}>
      <SelectTrigger size="sm" className="w-auto max-w-72" aria-label="Version">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {versions.map((v) => <SelectItem key={v.number} value={String(v.number)}>{v.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/**
 * SSO sign-in links (common-tech tech-standard/sso-loading-state.md): the clicked one shows a spinner until the
 * browser leaves for the provider, and every link ignores further clicks meanwhile (a second flow would fail the
 * first one's state check). Plain links, so sign-in still works without JS. Back restores the page from bfcache
 * busy: `pageshow` resets it. Modified clicks (new tab/window) leave this page as is, so they don't set busy.
 */
export function SsoLinks({ links }: { links: { id: string; name: string; href: string }[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => { if (e.persisted) setBusy(null); };
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);
  return links.map((l) => (
    <Button key={l.id} variant="outline" className="w-full aria-disabled:opacity-50" asChild>
      <a
        href={l.href}
        aria-busy={busy === l.id}
        aria-disabled={busy !== null}
        onClick={(e) => {
          if (busy !== null) return e.preventDefault();
          if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) setBusy(l.id);
        }}
      >
        {busy === l.id && <Loader2Icon className="animate-spin motion-reduce:animate-none" aria-hidden />}
        {busy === l.id ? `Redirecting to ${l.name}…` : `Continue with ${l.name}`}
      </a>
    </Button>
  ));
}
