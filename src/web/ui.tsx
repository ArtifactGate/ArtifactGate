'use client';

import { useActionState, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import type { ActionState } from './actions';

type ServerAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/** A form bound to a server action; shows its error / success / one-time secret below the fields. */
export function ActionForm({ action, children, className = 'form', confirm }: {
  action: ServerAction; children: ReactNode; className?: string; confirm?: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form
      action={formAction}
      className={className}
      aria-busy={pending}
      onSubmit={confirm ? (e) => { if (!window.confirm(confirm)) e.preventDefault(); } : undefined}
    >
      <fieldset disabled={pending} style={{ display: 'contents' }}>{children}</fieldset>
      {state && <Result state={state} />}
    </form>
  );
}

function Result({ state }: { state: NonNullable<ActionState> }) {
  return (
    <div className="form-result" role={state.error ? 'alert' : 'status'}>
      {state.error && <p className="alert alert-error">{state.error}</p>}
      {state.ok && <p className="alert alert-ok">{state.ok}</p>}
      {state.secret && (
        <div className="secret" aria-label={state.secret.label}>
          <code>{state.secret.value}</code>
          <CopyButton text={state.secret.value} />
        </div>
      )}
      {state.snippets?.map((s) => (
        <div className="snippet" key={s.label}>
          <div className="snippet-head"><span>{s.label}</span><CopyButton text={s.code} /></div>
          <pre>{s.code}</pre>
        </div>
      ))}
    </div>
  );
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/** Version picker for the viewer: navigates to ?v=N (keeps the rest of the path). */
export function VersionSelect({ current, versions, base }: { current: number; versions: { number: number; label: string }[]; base: string }) {
  const router = useRouter();
  return (
    <select
      className="version-select"
      aria-label="Version"
      value={current}
      onChange={(e) => router.push(`${base}?v=${e.target.value}`)}
    >
      {versions.map((v) => <option key={v.number} value={v.number}>{v.label}</option>)}
    </select>
  );
}
