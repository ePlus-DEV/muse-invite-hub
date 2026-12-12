/* D1-backed bot state with a KV-compatible surface (get/put/delete/list).
 *
 * Why: the Workers KV free tier allows only 1,000 puts/day account-wide.
 * This bot writes on the hot path of every Telegram update (update-ID dedup,
 * profile/menu bookkeeping, rate limits), and on 2026-12-12 the account
 * exceeded the KV put quota, blocking state writes for ~56 minutes. D1's
 * free tier allows ~100,000 rows written/day, which removes that pressure
 * (same reasoning as the ePlus Community bot, which is D1-only).
 *
 * Cutover design (no data loss, zero KV puts after deploy):
 * - All writes go to D1 only. The legacy BOT_STATE KV namespace is never
 *   written again (except delete(), see below).
 * - Reads check D1 first. On a D1 miss they fall back to a read-only KV
 *   lookup, so profiles/subscribers created before the migration keep
 *   working. Durable keys found in KV (profile:, notify:baseline,
 *   notify:sent:) are copied into D1 on first read (write-through), so the
 *   KV fallback naturally drains. Ephemeral keys (upd:, rl:, fail-*:,
 *   write-attempt:, notify:digest:) are returned as-is; their next write
 *   lands in D1 and the KV copy simply expires.
 * - delete() removes the key from BOTH stores. That is the /delete_data
 *   privacy path: a legacy KV copy must never resurrect a deleted profile
 *   through the read fallback. KV deletes are rare (explicit user action)
 *   and have their own quota, separate from puts.
 * - After a transition period with no KV reads left, the BOT_STATE binding
 *   and this fallback can be removed in a follow-up change.
 *
 * The table is created lazily (CREATE TABLE IF NOT EXISTS, once per
 * isolate) so deployment needs no separate migration step: creating the
 * empty D1 database and setting its ID as a build variable is enough.
 */

const DURABLE_PREFIXES = ["profile:", "notify:sent:"];
const DURABLE_KEYS = new Set(["notify:baseline"]);

function isDurable(key) {
  return DURABLE_KEYS.has(key) ||
    DURABLE_PREFIXES.some(prefix => key.startsWith(prefix));
}

export function makeBotStateStore(db, legacyKv = null, now = () => Date.now()) {
  if (!db || typeof db.prepare !== "function") {
    throw Error("D1 database binding (BOT_DB) is required");
  }
  let schemaReady = null;
  let cleanedUp = false;

  function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        await db.prepare(
          "CREATE TABLE IF NOT EXISTS bot_state (" +
          "key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)"
        ).run();
        await db.prepare(
          "CREATE INDEX IF NOT EXISTS bot_state_expires_at " +
          "ON bot_state (expires_at)"
        ).run();
      })();
      // Do not cache a failed schema setup for the isolate's lifetime.
      schemaReady.catch(() => { schemaReady = null; });
    }
    return schemaReady;
  }

  // Bounded, once-per-isolate sweep of expired rows. Expiry is also
  // enforced on every read, so correctness never depends on this cleanup.
  async function cleanupExpired() {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      await db.prepare(
        "DELETE FROM bot_state WHERE key IN (" +
        "SELECT key FROM bot_state WHERE expires_at IS NOT NULL " +
        "AND expires_at <= ? LIMIT 500)"
      ).bind(now()).run();
    } catch { /* Best effort; expired rows are invisible to reads. */ }
  }

  async function getFromD1(key) {
    await ensureSchema();
    const row = await db.prepare(
      "SELECT value FROM bot_state WHERE key = ? " +
      "AND (expires_at IS NULL OR expires_at > ?)"
    ).bind(key, now()).first();
    return row ? row.value : null;
  }

  async function putToD1(key, value, expirationTtl) {
    await ensureSchema();
    const expiresAt = Number.isFinite(expirationTtl) && expirationTtl > 0
      ? now() + expirationTtl * 1000
      : null;
    await db.prepare(
      "INSERT INTO bot_state (key, value, expires_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value, " +
      "expires_at = excluded.expires_at"
    ).bind(key, String(value), expiresAt).run();
    await cleanupExpired();
  }

  return {
    async get(key) {
      const value = await getFromD1(key);
      if (value !== null) return value;
      if (!legacyKv) return null;
      const legacy = await legacyKv.get(key);
      if (legacy === null) return null;
      if (isDurable(key)) {
        // Migrate on first read; a failed copy must not lose the value.
        try { await putToD1(key, legacy); } catch { /* Retry next read. */ }
      }
      return legacy;
    },

    async put(key, value, options = {}) {
      await putToD1(key, value, options?.expirationTtl);
    },

    async delete(key) {
      await ensureSchema();
      await db.prepare("DELETE FROM bot_state WHERE key = ?")
        .bind(key).run();
      if (legacyKv) await legacyKv.delete(key);
    },

    /* KV list semantics used by notify-worker: {prefix, limit, cursor}
     * -> {keys: [{name}], list_complete, cursor}. Merges D1 keys with any
     * not-yet-migrated legacy KV keys (D1 wins on duplicates). The cursor
     * is the last returned key name, which keeps pagination stable across
     * the merged, sorted result. */
    async list({ prefix = "", limit = 1000, cursor = null } = {}) {
      await ensureSchema();
      // substr comparison, not LIKE: SQLite LIKE is case-insensitive for
      // ASCII and would treat %/_ in the prefix as wildcards.
      const rows = await db.prepare(
        "SELECT key FROM bot_state WHERE substr(key, 1, length(?)) = ? " +
        "AND (expires_at IS NULL OR expires_at > ?) ORDER BY key"
      ).bind(prefix, prefix, now()).all();
      const names = new Set((rows.results || []).map(row => row.key));
      if (legacyKv && typeof legacyKv.list === "function") {
        let kvCursor = undefined;
        do {
          const page = await legacyKv.list(
            { prefix, limit: 1000, cursor: kvCursor });
          for (const item of page.keys || []) names.add(item.name);
          kvCursor = page.list_complete ? null : page.cursor;
        } while (kvCursor);
      }
      const sorted = [...names].sort();
      const start = cursor
        ? sorted.findIndex(name => name > cursor)
        : 0;
      const from = start === -1 ? sorted.length : start;
      const pageNames = sorted.slice(from, from + limit);
      const complete = from + pageNames.length >= sorted.length;
      return {
        keys: pageNames.map(name => ({ name })),
        list_complete: complete,
        cursor: complete ? null : pageNames.at(-1)
      };
    }
  };
}
