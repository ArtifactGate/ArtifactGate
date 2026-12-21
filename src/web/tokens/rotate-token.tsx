'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import type { ActionState } from '../actions';
import { ActionForm, CopyButton } from '../ui';

type ServerAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;
type Rotated = { name: string; token: string };
const ShowCtx = createContext<(r: Rotated) => void>(() => {});

/**
 * Holds a rotated token above the token table. Rotating revokes the old token, so the refresh that follows renders
 * its row as "revoked" and unmounts the row's form: a secret kept in that form's state would vanish unseen. The
 * dialog lives here instead, and is retired when the page is hidden (Activity) or left, like ActionForm's secrets.
 */
export function RotatedTokenProvider({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<Rotated | null>(null);
  useEffect(() => () => setShown(null), []);
  return (
    <ShowCtx.Provider value={setShown}>
      {children}
      <Dialog open={!!shown} onOpenChange={(o) => { if (!o) setShown(null); }}>
        <DialogContent className="gap-4 p-6">
          <DialogTitle className="font-semibold">New token for “{shown?.name}”</DialogTitle>
          <DialogDescription>The old token no longer works. Copy this one now: it won&apos;t be shown again.</DialogDescription>
          {shown && (
            <div className="flex min-w-0 items-center gap-2 rounded-md border bg-muted/50 p-2" role="status" aria-label="New token">
              <code className="min-w-0 flex-1 truncate font-mono text-xs">{shown.token}</code>
              <CopyButton text={shown.token} />
            </div>
          )}
          <div className="flex justify-end">
            <DialogClose asChild><Button variant="outline">Close</Button></DialogClose>
          </div>
        </DialogContent>
      </Dialog>
    </ShowCtx.Provider>
  );
}

/**
 * Rotate button for one token row. The server action's result is handed to the provider from inside the action
 * call (before the refresh can unmount this row), and the secret is stripped from the form's own state.
 */
export function RotateTokenButton({ tokenId, name, action }: { tokenId: string; name: string; action: ServerAction }) {
  const show = useContext(ShowCtx);
  const rotate: ServerAction = async (prev, fd) => {
    const r = await action(prev, fd);
    if (r?.secret) {
      show({ name, token: r.secret.value });
      return { ok: r.ok };
    }
    return r;
  };
  return (
    <ActionForm action={rotate} confirm={{ title: `Rotate “${name}”?`, description: 'You get a new token with the same settings; the old one stops working immediately.', action: 'Rotate', safe: true }}>
      <input type="hidden" name="tokenId" value={tokenId} />
      <Button variant="ghost" size="sm" type="submit">Rotate</Button>
    </ActionForm>
  );
}
