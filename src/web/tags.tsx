'use client';

import { useId, useState } from 'react';
import { PlusIcon, TagIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { ActionState } from './actions';
import { ActionForm } from './ui';

type ServerAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;

export function TagList({ tags, className }: { tags: string[]; className?: string }) {
  if (!tags.length) return null;
  return (
    <span className={`flex flex-wrap gap-1 ${className ?? ''}`}>
      {tags.map((t) => <Badge key={t} variant="secondary" className="font-normal">{t}</Badge>)}
    </span>
  );
}

/**
 * Edit the tags of a project or artifact: tick existing entity tags, type new ones (when allowed), Save.
 * The server action is passed in from the page (client modules can't import inline server functions).
 */
export function TagEditor({ type, id, current, suggestions, canCreate, action, triggerSize = 'default' }: {
  type: 'project' | 'artifact';
  id: string;
  current: string[];
  suggestions: string[];
  canCreate: boolean;
  action: ServerAction;
  triggerSize?: 'default' | 'sm';
}) {
  const [open, setOpen] = useState(false);
  const baseId = useId();
  const [selected, setSelected] = useState<string[]>(current);
  const [added, setAdded] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const lower = (s: string) => s.toLowerCase();
  const options = [...current, ...suggestions, ...added].filter((t, i, all) => all.findIndex((x) => lower(x) === lower(t)) === i)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

  const toggle = (t: string, on: boolean) => setSelected((s) => (on ? [...s, t] : s.filter((x) => lower(x) !== lower(t))));
  const addDraft = () => {
    const t = draft.replace(/\s+/g, ' ').trim();
    if (!t || t.length > 40) return;
    const existing = options.find((o) => lower(o) === lower(t));
    if (!existing) setAdded((a) => [...a, t]);
    toggle(existing ?? t, true);
    setDraft('');
  };

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (o) { setSelected(current); setAdded([]); } }}>
      <PopoverTrigger asChild>
        <Button variant="outline" size={triggerSize}><TagIcon />Tags</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <ActionForm action={action} className="grid gap-3" onSuccess={() => setOpen(false)}>
          <input type="hidden" name="type" value={type} />
          <input type="hidden" name="id" value={id} />
          {selected.map((t) => <input key={t} type="hidden" name="tag" value={t} />)}
          <div className="max-h-56 overflow-y-auto">
            {options.length ? options.map((t, i) => {
              const checked = selected.some((s) => lower(s) === lower(t));
              const fieldId = `${baseId}-${i}`; // tag names can hold spaces: never use them in an id
              return (
                <div key={t} className="flex items-center gap-2 py-1">
                  <Checkbox id={fieldId} checked={checked} onCheckedChange={(v) => toggle(t, v === true)} />
                  <Label htmlFor={fieldId} className="font-normal">{t}</Label>
                </div>
              );
            }) : <p className="text-sm text-muted-foreground">No tags in this entity yet.</p>}
          </div>
          {canCreate && (
            <div className="flex gap-2">
              <Input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addDraft(); } }}
                placeholder="New tag"
                aria-label="New tag"
                maxLength={40}
                className="h-8"
              />
              <Button type="button" variant="outline" size="icon" aria-label="Add tag" onClick={addDraft}><PlusIcon /></Button>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button>
            <Button size="sm" type="submit">Save</Button>
          </div>
        </ActionForm>
      </PopoverContent>
    </Popover>
  );
}
