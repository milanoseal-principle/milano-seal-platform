// Minimal in-memory stand-in for the Supabase query builder, sufficient for
// read-model unit tests (select/eq/in/not-null/gt/order/limit/maybeSingle/insert).
// It records every query so tests can assert bounded reads.

type Row = Record<string, unknown>;

export type FakeOptions = {
  failTables?: Set<string>;
  uniqueKeys?: Record<string, string>;
  /** Called before each read executes; lets a test commit a concurrent change. */
  beforeRead?: (table: string, readIndex: number, tables: Record<string, Row[]>) => void;
};

export function createFakeSupabase(tables: Record<string, Row[]>, options: FakeOptions = {}) {
  const queries: Array<{ table: string; limit: number | null; inSize: number | null }> = [];

  function from(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    const orders: Array<{ column: string; ascending: boolean }> = [];
    let limit: number | null = null;
    let inSize: number | null = null;

    const run = () => {
      options.beforeRead?.(table, queries.length, tables);
      queries.push({ table, limit, inSize });
      if (options.failTables?.has(table)) return { data: null, error: { message: "read failed" } };
      let rows = (tables[table] ?? []).filter(row => filters.every(f => f(row)));
      rows = [...rows].sort((a, b) => {
        for (const { column, ascending } of orders) {
          const x = String(a[column] ?? "");
          const y = String(b[column] ?? "");
          if (x !== y) return (x < y ? -1 : 1) * (ascending ? 1 : -1);
        }
        return 0;
      });
      if (limit !== null) rows = rows.slice(0, limit);
      return { data: rows.map(row => ({ ...row })), error: null };
    };

    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => { filters.push(row => row[column] === value); return builder; },
      in: (column: string, values: unknown[]) => {
        inSize = values.length;
        filters.push(row => values.includes(row[column]));
        return builder;
      },
      not: (column: string, _op: string, _value: unknown) => {
        filters.push(row => row[column] !== null && row[column] !== undefined);
        return builder;
      },
      // PostgREST boolean filter strings are not interpreted; fixtures only
      // contain rows the real filter would select.
      or: (_expression: string) => builder,
      gt: (column: string, value: unknown) => { filters.push(row => String(row[column]) > String(value)); return builder; },
      order: (column: string, opts?: { ascending?: boolean }) => {
        orders.push({ column, ascending: opts?.ascending ?? true });
        return builder;
      },
      limit: (n: number) => { limit = n; return builder; },
      maybeSingle: async () => {
        const result = run();
        if (result.error) return result;
        return { data: result.data?.[0] ?? null, error: null };
      },
      insert: async (row: Row) => {
        if (options.failTables?.has(`${table}:insert`)) return { error: { code: "XX000", message: "write failed" } };
        const key = options.uniqueKeys?.[table];
        const existing = tables[table] ?? (tables[table] = []);
        if (key && existing.some(r => r[key] === row[key])) {
          return { error: { code: "23505", message: "duplicate key" } };
        }
        existing.push({ id: `row-${existing.length + 1}`, occurred_at: new Date().toISOString(), ...row });
        return { error: null };
      },
      then: (resolve: (value: ReturnType<typeof run>) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve().then(run).then(resolve, reject),
    };
    return builder;
  }

  return { client: { from } as never, queries, tables };
}
