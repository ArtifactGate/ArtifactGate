/** IN-list size per query: SQLite and Postgres cap bound parameters (~32k / 65k); big entities and exports exceed that. */
export const IN_CHUNK = 1000;

/** Runs an IN-list lookup in chunks of IN_CHUNK ids and concatenates the rows. */
export async function inChunks<T>(ids: string[], run: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) out.push(...(await run(ids.slice(i, i + IN_CHUNK))));
  return out;
}
