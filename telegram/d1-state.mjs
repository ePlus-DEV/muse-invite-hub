/* D1 bot state with per-key expiry and lazy schema initialization. */
export function makeBotStateStore(db, now = () => Date.now()) {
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
    get: getFromD1,

    // One indexed read and one atomic insert per recipient, including a
    // backlog of many publications. Bind JSON to avoid per-key SQL parameters.
    async existingKeys(keys) {
      await ensureSchema();
      const rows = await db.prepare(
        "SELECT key FROM bot_state WHERE key IN (SELECT value FROM json_each(?)) " +
        "AND (expires_at IS NULL OR expires_at > ?)"
      ).bind(JSON.stringify(keys), now()).all();
      return new Set(rows.results.map(row => row.key));
    },

    async markDelivered(keys) {
      await ensureSchema();
      await db.prepare(
        "INSERT OR REPLACE INTO bot_state (key, value, expires_at) " +
        "SELECT value, '1', NULL FROM json_each(?)"
      ).bind(JSON.stringify(keys)).run();
    },

    async put(key, value, options = {}) {
      await putToD1(key, value, options?.expirationTtl);
    },

    async delete(key) {
      await ensureSchema();
      await db.prepare("DELETE FROM bot_state WHERE key = ?")
        .bind(key).run();
    },

    // Keyset pagination keeps each subscriber batch bounded.
    async list({ prefix = "", limit = 1000, cursor = null } = {}) {
      await ensureSchema();
      // substr comparison, not LIKE: SQLite LIKE is case-insensitive for
      // ASCII and would treat %/_ in the prefix as wildcards.
      const rows = await db.prepare(
        "SELECT key FROM bot_state WHERE key >= ? AND key < ? AND substr(key, 1, length(?)) = ? " +
        "AND (expires_at IS NULL OR expires_at > ?) AND key > ? ORDER BY key LIMIT ?"
      ).bind(prefix, prefix + String.fromCodePoint(0x10ffff), prefix, prefix,
        now(), cursor ?? "", limit + 1).all();
      const pageNames = rows.results.slice(0, limit).map(row => row.key);
      const complete = rows.results.length <= limit;
      return {
        keys: pageNames.map(name => ({ name })),
        list_complete: complete,
        cursor: complete ? null : pageNames.at(-1)
      };
    }
  };
}
