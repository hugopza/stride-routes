/** TEST ONLY: the subset of the Supabase query builder the sync store and the merge import use. */
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;
export interface FakeQuery {
  table: string;
  op: "select" | "insert" | "upsert" | "update" | "delete";
  columns: string | null;
  values: Row[];
  filters: { column: string; op: "eq" | "gte" | "lte" | "in"; value: unknown }[];
  onConflict: string[];
  ignoreDuplicates: boolean;
  limit: number;
  from?: number;
  order?: { column: string; ascending: boolean };
}
export type Execute = (q: FakeQuery) => Promise<Row[]>;

export function fakeSupabase(execute: Execute): SupabaseClient {
  const from = (table: string) => {
    const q: FakeQuery = { table, op: "select", columns: null, values: [], filters: [], onConflict: [], ignoreDuplicates: false, limit: Infinity };
    const run = (single: boolean) =>
      execute(q).then(
        (rows) => ({ data: single ? (rows[0] ?? null) : q.columns || q.op === "select" ? rows : null, error: null }),
        (e: Error) => ({ data: null, error: { message: e.message } }),
      );
    const write = (op: FakeQuery["op"]) => (values?: Row | Row[], o?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
      Object.assign(q, { op, values: values ? [values].flat() : [], onConflict: o?.onConflict?.split(",") ?? [], ignoreDuplicates: o?.ignoreDuplicates ?? false });
      return b;
    };
    const filter = (op: "eq" | "gte" | "lte" | "in") => (column: string, value: unknown) => {
      q.filters.push({ column, op, value });
      return b;
    };
    const b = {
      select: (c: string) => ((q.columns = c), b),
      insert: write("insert"), upsert: write("upsert"), update: write("update"), delete: write("delete"),
      eq: filter("eq"), gte: filter("gte"), lte: filter("lte"), in: filter("in"),
      order: (c: string, o?: { ascending?: boolean }) => ((q.order ??= { column: c, ascending: o?.ascending !== false }), b),
      limit: (n: number) => ((q.limit = n), b),
      range: (a: number, z: number) => (Object.assign(q, { from: a, limit: z - a + 1 }), b),
      maybeSingle: () => run(true),
      then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => run(false).then(ok, ko),
    };
    return b;
  };
  return { from } as unknown as SupabaseClient;
}

/** In-memory tables. `log` records every write operation as "op table". */
export function memoryDb(tables: Record<string, Row[]> = {}) {
  const log: string[] = [];
  let id = 0;
  const execute: Execute = async (q) => {
    const rows = (tables[q.table] ??= []);
    const hit = (r: Row) =>
      q.filters.every((f) => (f.op === "eq" ? r[f.column] === f.value : f.op === "gte" ? String(r[f.column]) >= String(f.value) : f.op === "lte" ? r[f.column] != null && String(r[f.column]) <= String(f.value) : (f.value as unknown[]).includes(r[f.column])));
    if (q.op === "select") {
      const { column, ascending } = q.order ?? { column: "", ascending: true };
      const found = rows.filter(hit);
      if (column) found.sort((a, b) => (ascending ? 1 : -1) * String(a[column]).localeCompare(String(b[column]), "en", { numeric: true }));
      // The hosted API never returns more than 1000 rows, and says nothing about it.
      return found.slice(q.from ?? 0, (q.from ?? 0) + Math.min(q.limit, 1000)).map((r) => ({ ...r }));
    }
    log.push(`${q.op} ${q.table}`);
    if (q.op === "update") return rows.filter(hit).map((r) => Object.assign(r, q.values[0]));
    if (q.op === "delete") {
      tables[q.table] = rows.filter((r) => !hit(r));
      return [];
    }
    const out: Row[] = [];
    for (const v of q.values) {
      const same = q.onConflict.length ? rows.find((r) => q.onConflict.every((c) => r[c] === v[c])) : undefined;
      if (same && q.ignoreDuplicates) continue;
      if (same) out.push(Object.assign(same, v));
      else {
        const row = { id: `row-${++id}`, ...v };
        rows.push(row);
        out.push(row);
      }
    }
    return out;
  };
  return { tables, log, client: fakeSupabase(execute) };
}
