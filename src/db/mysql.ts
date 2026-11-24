import {
  CompiledQuery, Kysely, MysqlDialect, OperationNodeTransformer, sql,
  type AlterTableColumnAlterationNode, type AlterTableNode, type ColumnDefinitionNode, type ForeignKeyConstraintNode, type ColumnNode, type ColumnUpdateNode, type CreateIndexNode, type CreateTableNode,
  type InsertQueryNode, type KyselyPlugin, type OperationNode, type PluginTransformQueryArgs, type PluginTransformResultArgs,
  type QueryResult, type ReferenceNode, type RootOperationNode, type UnknownRow,
} from 'kysely';
import mysql from 'mysql2';
import type { DB } from './types';

/**
 * MySQL 8.0+ / MariaDB 10.11+ (`DB_DIALECT=mysql`). The schema and queries stay written once, portably (text ids,
 * integer booleans, `onConflict`); `MysqlPortability` translates the few things MySQL spells differently:
 *
 * - Column types. MySQL can't key or index `text`. A `text` column that is a primary key, unique, a foreign key or in
 *   a key constraint becomes `varchar(255)` (paths, slugs, emails and hashes are capped at 255 by the app); every
 *   other `text` becomes `longtext` (search bodies run to 200 KB). Indexes made separately (`createIndex`) index a
 *   255-character prefix of each column, which covers those same capped values whole. A literal default on such a
 *   column is written as an expression (`default ('{}')`), the only form MySQL 8 accepts on text.
 * - Inline column `references` become table-level foreign keys (MySQL 8 ignores the inline form; see foreignKey).
 * - Tables are `utf8mb4` with the binary collation: comparisons and unique keys are exact, as on Postgres and SQLite
 *   (MySQL's default collation would make `A` = `a` and `é` = `e`).
 * - `onConflict(...).doUpdateSet(...)` → `on duplicate key update`, with `excluded.col` → `values(col)`; a
 *   `.where(cond)` on it → `col = if(cond, new, col)` for each column;
 *   `doNothing()` → `on duplicate key update <col> = <col>` (a no-op; `insert ignore` would also swallow foreign-key
 *   and length errors). Row counts can't tell "inserted" from "already there" here: code that needs to know uses
 *   `insertIfAbsent` (src/db/insert.ts).
 * - No `RETURNING` on MySQL: queries are written without it.
 *
 * Sessions run READ COMMITTED (as Postgres) in strict mode. mysql2's default "found rows" flag stays on: an UPDATE
 * reports matched rows, as Postgres. `LIKE` patterns go through `likeContains` (src/db/portable.ts).
 */
export function createMysqlDb(url: string): Kysely<DB> {
  const pool = mysql.createPool({ uri: url, charset: 'utf8mb4_bin', supportBigNumbers: true, bigNumberStrings: false, connectionLimit: 10 });
  return new Kysely<DB>({
    dialect: new MysqlDialect({
      pool,
      onCreateConnection: async (conn) => {
        // Not NO_BACKSLASH_ESCAPES: Kysely's driver sends parameters through mysql2's client-side escaping, which uses
        // backslashes (with that mode on, the server would keep them in the stored text). LIKE uses `likeContains`.
        await conn.executeQuery(CompiledQuery.raw("set session sql_mode = concat(@@sql_mode, ',STRICT_ALL_TABLES')"));
        await conn.executeQuery(CompiledQuery.raw('set session transaction isolation level read committed'));
      },
    }),
    plugins: [new MysqlPortability()],
  });
}

const KEY = 'varchar(255)';
const PREFIX = 255;

class Portability extends OperationNodeTransformer {
  /** Columns made `longtext` per table: an index on them needs a prefix length; any other column must not get one. */
  readonly #longText = new Map<string, Set<string>>();

  protected override transformCreateTable(node: CreateTableNode): CreateTableNode {
    const long = new Set<string>();
    this.#longText.set(node.table.table.identifier.name, long);
    for (const c of node.columns) if (isLongText(c, false)) long.add(c.column.column.name);
    const keyed = new Set<string>();
    for (const c of node.constraints ?? []) {
      for (const col of (c as { columns?: readonly ColumnNode[] }).columns ?? []) keyed.add(col.column.name);
    }
    for (const k of keyed) long.delete(k);
    const out = super.transformCreateTable(node);
    return {
      ...out,
      columns: out.columns.map((c) => withoutReferences(columnType(c, keyed.has(c.column.column.name)))),
      constraints: [...(out.constraints ?? []), ...out.columns.flatMap(foreignKey)],
      endModifiers: [...(node.endModifiers ?? []), sql.raw('character set utf8mb4 collate utf8mb4_bin').toOperationNode()],
    };
  }

  protected override transformAlterTable(node: AlterTableNode): AlterTableNode {
    const out = super.transformAlterTable(node);
    if (!out.columnAlterations) return out;
    // `add column …, add foreign key …` in one statement (Kysely prints addConstraint without the comma).
    return {
      ...out,
      columnAlterations: out.columnAlterations.flatMap((a): AlterTableColumnAlterationNode[] => (a.kind === 'AddColumnNode'
        ? [{ ...a, column: withoutReferences(columnType(a.column, false)) }, ...foreignKey(a.column).map((fk) => ({ kind: 'AddConstraintNode', constraint: fk }) as never)]
        : [a])),
    };
  }

  protected override transformCreateIndex(node: CreateIndexNode): CreateIndexNode {
    if (node.where) throw new Error(`index ${node.name.name}: MySQL has no partial indexes`);
    // A table created by an earlier process (an upgrade running only new migrations) is unknown here: prefix text the
    // safe way round (every column), which is what all indexes before 0019 needed. New tables are tracked exactly.
    const long = node.table ? this.#longText.get(node.table.table.identifier.name) : undefined;
    return {
      ...super.transformCreateIndex(node),
      columns: node.columns?.map((c) => {
        if (c.kind !== 'ColumnNode') return c;
        const name = (c as ColumnNode).column.name;
        return !long || long.has(name) ? sql`${sql.id(name)}(${sql.raw(String(PREFIX))})`.toOperationNode() : c;
      }),
    };
  }

  protected override transformInsertQuery(node: InsertQueryNode): InsertQueryNode {
    const out = super.transformInsertQuery(node);
    const oc = out.onConflict;
    if (!oc) return out;
    if (oc.indexWhere) throw new Error('MySQL has no partial unique indexes (on conflict (…) where)');
    const first = oc.columns?.[0] ?? out.columns?.[0];
    if (!first) throw new Error('on conflict do nothing needs a column on MySQL');
    let updates: ColumnUpdateNode[] = oc.doNothing
      ? [{ kind: 'ColumnUpdateNode', column: first, value: first }]
      : (oc.updates ?? []).map((u) => ({ ...u, value: excludedToValues(u.value) }));
    if (oc.updateWhere && !oc.doNothing) {
      // `do update set … where <cond>` → `col = if(<cond>, <new>, col)` per column. MySQL assigns left to right and
      // later expressions see earlier results, so the columns <cond> reads are assigned last (it sees the old row).
      const cond = excludedToValues(oc.updateWhere.where);
      const read = columnsIn(cond);
      const guarded = updates.map((u) => ({ ...u, value: sql`if(${asNode(cond)}, ${asNode(u.value)}, ${asNode(u.column)})`.toOperationNode() }));
      const name = (u: ColumnUpdateNode) => (u.column as ColumnNode).column.name;
      updates = [...guarded.filter((u) => !read.has(name(u))), ...guarded.filter((u) => read.has(name(u)))];
    }
    return { ...out, onConflict: undefined, onDuplicateKey: { kind: 'OnDuplicateKeyNode', updates } };
  }
}

/**
 * MySQL (before 9.0) parses an inline `col … references t(id)` and silently ignores it: no foreign key, no cascade.
 * Every column reference becomes a table-level `foreign key (col) references …` (its on delete/update kept), which
 * MySQL and MariaDB both enforce.
 */
const withoutReferences = (c: ColumnDefinitionNode): ColumnDefinitionNode => (c.references ? { ...c, references: undefined } : c);
function foreignKey(c: ColumnDefinitionNode): ForeignKeyConstraintNode[] {
  return c.references ? [{ kind: 'ForeignKeyConstraintNode', columns: [c.column], references: c.references }] : [];
}

const isLongText = (c: ColumnDefinitionNode, inConstraint: boolean) => {
  const t = c.dataType as { kind: string; dataType?: string };
  return t.kind === 'DataTypeNode' && t.dataType === 'text' && !(c.primaryKey || c.unique || c.references || inConstraint);
};

/** `text` → `varchar(255)` for keys, `longtext` otherwise; literal defaults on long text as expressions. */
function columnType(c: ColumnDefinitionNode, inConstraint: boolean): ColumnDefinitionNode {
  const t = c.dataType as { kind: string; dataType?: string };
  if (t.kind !== 'DataTypeNode' || t.dataType !== 'text') return c;
  if (c.primaryKey || c.unique || c.references || inConstraint) return { ...c, dataType: sql.raw(KEY).toOperationNode() };
  const def = c.defaultTo;
  return {
    ...c,
    dataType: sql.raw('longtext').toOperationNode(),
    ...(def && { defaultTo: { ...def, defaultValue: sql`(${toRawValue(def.defaultValue)})`.toOperationNode() } }),
  };
}

/** An operation node inside a `sql` template (a bare node would be sent as a parameter value). */
const asNode = (n: OperationNode) => ({ toOperationNode: () => n });

/** A default's value node as SQL (a literal ValueNode is inlined: DDL takes no parameters). */
function toRawValue(n: OperationNode) {
  const v = n as { kind: string; value?: unknown };
  return v.kind === 'ValueNode' ? sql.lit(v.value as string) : asNode(n);
}

/** Postgres/SQLite `excluded.col` is MySQL's `values(col)`, anywhere inside the expression. */
class ExcludedToValues extends OperationNodeTransformer {
  protected override transformReference(node: ReferenceNode): ReferenceNode {
    const r = node as unknown as { table?: { table: { identifier: { name: string } } }; column: { kind: string; column?: { name: string } } };
    if (r.table?.table.identifier.name === 'excluded' && r.column.kind === 'ColumnNode') {
      return sql`values(${sql.id(r.column.column!.name)})`.toOperationNode() as never;
    }
    return super.transformReference(node);
  }
}
const excluded = new ExcludedToValues();
const excludedToValues = (n: OperationNode): OperationNode => excluded.transformNode(n);

/** Names of the columns an expression reads. */
function columnsIn(n: unknown, out = new Set<string>()): Set<string> {
  if (!n || typeof n !== 'object') return out;
  const o = n as { kind?: string; column?: { name?: string } };
  if (o.kind === 'ColumnNode' && o.column?.name) out.add(o.column.name);
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) v.forEach((x) => columnsIn(x, out));
    else if (v && typeof v === 'object') columnsIn(v, out);
  }
  return out;
}

export class MysqlPortability implements KyselyPlugin {
  readonly #t = new Portability();
  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    return this.#t.transformNode(args.node);
  }
  async transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
    return args.result;
  }
}
