import type { Directory, DirectoryMember } from '@/google/directory';
import { DirectoryError } from '@/google/directory';

/** In-memory Directory. `failOn(group)` → that call throws like a 503 that outlived its retries. Groups are matched lowercased. */
export function fakeDirectory(groups: Record<string, DirectoryMember[]>, opts: { failOn?: (group: string) => boolean; hang?: (group: string) => boolean; onList?: (group: string) => Promise<void> | void } = {}): Directory & { groups: typeof groups } {
  const get = (g: string) => {
    if (opts.failOn?.(g.toLowerCase())) throw new DirectoryError('fake directory failure', 503);
    return groups[g.toLowerCase()];
  };
  const contains = (g: string, email: string, seen = new Set<string>()): boolean => {
    if (seen.has(g)) return false;
    seen.add(g);
    return (get(g) ?? []).some((m) => (m.type === 'USER' && (m.id === email || m.email.toLowerCase() === email.toLowerCase())) || (m.type === 'GROUP' && contains(m.email.toLowerCase(), email, seen)));
  };
  return {
    groups,
    async groupExists(g) { return !!get(g); },
    async hasMember(g, email) {
      if (opts.hang?.(g.toLowerCase())) await new Promise(() => {}); // never answers
      if (!get(g)) throw new DirectoryError('group not found', 404);
      return contains(g.toLowerCase(), email);
    },
    async listMembers(g) {
      await opts.onList?.(g.toLowerCase());
      const m = get(g);
      if (!m) throw new DirectoryError('group not found', 404);
      return m;
    },
  };
}
