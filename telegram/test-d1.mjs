import { DatabaseSync } from "node:sqlite";

/* Real SQLite behind the D1 prepare/bind/first/all/run surface, so the
 * adapter's actual SQL (upsert, expiry filter, prefix scan) is exercised. */
export function fakeD1() {
  const sqlite = new DatabaseSync(":memory:");
  return {
    async batch(stmts) { const out=[]; for (const s of stmts) out.push(await s.run()); return out; },
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      let params = [];
      const bound = {
        bind(...args) { params = args; return bound; },
        async first() { return stmt.get(...params) ?? null; },
        async all() { return { results: stmt.all(...params) }; },
        async run() { const {changes}=stmt.run(...params); return { success: true,meta:{changes} }; }
      };
      return bound;
    }
  };
}
