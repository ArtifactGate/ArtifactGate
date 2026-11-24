/** A unique-constraint violation on any dialect (pg 23505; better-sqlite3 SQLITE_CONSTRAINT_UNIQUE / _PRIMARYKEY; mysql ER_DUP_ENTRY). */
export function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: unknown })?.code;
  return code === '23505' || code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || code === 'ER_DUP_ENTRY';
}

/**
 * Runs `f` again when it lost a race on a unique key (e.g. two publishes picking the same free slug at once): the
 * retry sees the winner's committed row and picks the next free value (each round at least one racer wins, so N
 * concurrent writers need at most N rounds). Anything else, or the last failure, rethrows.
 */
export async function retryOnUnique<T>(f: () => Promise<T>, attempts = 8): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i >= attempts || !isUniqueViolation(e)) throw e;
    }
  }
}
