/* D1 bot state with per-key expiry and lazy schema initialization. */
// Across requests share only completed setup and sweep times per binding.
// In-flight D1 promises belong to the request that started them.
const initialized = new WeakSet();
const lastSweep = new WeakMap();

export function makeBotStateStore(db, now = () => Date.now(), usage = null) {
  if (!db || typeof db.prepare !== "function") {
    throw Error("D1 database binding (BOT_DB) is required");
  }
  // Only the notification endpoint requests counters. Both first-row
  // queries have a unique key, so all() retains metadata without extra SQL.
  async function execute(statement, method) {
    if (!usage) return statement[method]();
    const result = await (method === "run" ? statement.run() : statement.all());
    const meta = result.meta;
    if (Number.isSafeInteger(meta?.rows_read) && Number.isSafeInteger(meta?.rows_written)) {
      usage.read += meta.rows_read;
      usage.written += meta.rows_written;
    } else {
      usage.complete = false;
    }
    return method === "first" ? result.results[0] ?? null : result;
  }

  let schemaReady = null;

  function ensureSchema() {
    if (initialized.has(db)) return;
    if (!schemaReady) {
      schemaReady = (async () => {
        await execute(db.prepare(
          "CREATE TABLE IF NOT EXISTS bot_state (" +
          "key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)"
        ), "run");
        await execute(db.prepare(
          "CREATE INDEX IF NOT EXISTS bot_state_expires_at " +
          "ON bot_state (expires_at)"
        ), "run");
        initialized.add(db);
      })();
      // Do not cache a failed schema setup for the isolate's lifetime.
      schemaReady.catch(() => { schemaReady = null; });
    }
    return schemaReady;
  }

  // Reads always enforce TTL. Storage pressure bypasses the throttle.
  async function cleanupExpired(force = false) {
    const time = now();
    const last = lastSweep.get(db);
    if (!force && last !== undefined && time >= last && time - last < 60_000) return;
    lastSweep.set(db, time);
    try {
      await execute(db.prepare(
        "DELETE FROM bot_state WHERE key IN (" +
        "SELECT key FROM bot_state WHERE expires_at IS NOT NULL " +
        "AND expires_at <= ? LIMIT 500)"
      ).bind(time), "run");
    } catch {
      if (lastSweep.get(db) === time) lastSweep.delete(db);
    }
  }

  async function getFromD1(key) {
    await ensureSchema();
    const row = await execute(db.prepare(
      "SELECT value FROM bot_state WHERE key = ? " +
      "AND (expires_at IS NULL OR expires_at > ?)"
    ).bind(key, now()), "first");
    return row ? row.value : null;
  }

  // History writers stage immutable generations with a two-day TTL and
  // publish single-generation snapshots. Reclaim superseded chunks BEFORE
  // writing: a full database cannot run the normal post-write expiry
  // sweep. Only the current head generation is kept.
  async function pruneHistory(kind) {
    const root="github-index:v1:"+kind+":";
    const cutoff=now()+8*24*3600000; // any superseded generation incl. legacy 7d-TTL rows
    await execute(db.prepare(
      "DELETE FROM bot_state WHERE key IN ("+
      "SELECT key FROM bot_state WHERE key>=? AND key<? "+
      "AND key GLOB ? AND expires_at IS NOT NULL AND expires_at<=? "+
      "AND substr(key,?,36) <> COALESCE((SELECT json_extract(value,'$.generation') FROM bot_state WHERE key=?),'') "+
      "LIMIT 10000)"
    ).bind(root,root+"g",root+"????????-????-????-????-????????????:[0-9]*",
      cutoff,root.length+1,root+"head"), "run");
  }

  async function putToD1(key, value, expirationTtl) {
    await ensureSchema();
    const history=/^github-index:v1:(issues|closed-prs):[a-f0-9-]{36}:0$/.exec(key);
    if(history){
      try { await pruneHistory(history[1]); }
      catch { /* Cache housekeeping must not block a fresh write. */ }
    }
    const expiresAt = Number.isFinite(expirationTtl) && expirationTtl > 0
      ? now() + expirationTtl * 1000
      : null;
    const write=()=>execute(db.prepare(
      "INSERT INTO bot_state (key, value, expires_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value, " +
      "expires_at = excluded.expires_at " +
      "WHERE bot_state.value IS NOT excluded.value OR bot_state.expires_at IS NOT excluded.expires_at"
    ).bind(key, String(value), expiresAt), "run");
    try { await write(); }
    catch(error) {
      const reason=String(error?.message)+" "+String(error?.cause?.message);
      if(!key.startsWith("notify:snapshot:"))throw error;
      let large=false;
      // Some D1 bindings return only a generic write error. A constant
      // query reports allocated bytes without scanning or exposing rows.
      if(/D1_ERROR/i.test(reason) && !/daily|quota|SQLITE_BUSY|constraint/i.test(reason)){
        try {
          const result=await execute(db.prepare("SELECT 1"), "all");
          large=result.meta?.size_after>=490_000_000;
        } catch { /* preserve the write failure */ }
      }
      if(!large && !/SQLITE_FULL|exceeded maximum (?:db|database) size|account storage limit|database or disk is full|database (?:size|storage) limit|storage capacity/i.test(reason))throw error;
      await cleanupExpired(true);
      for(const kind of ["issues","closed-prs"])await pruneHistory(kind);
      try { await write(); }
      catch(retry){
        if(large && /D1_ERROR/i.test(String(retry?.message)))
          throw Error("D1_LARGE_SNAPSHOT",{cause:retry});
        throw retry;
      }
    }
    await cleanupExpired();
  }

  return {
    get: getFromD1,

    // One indexed read and one atomic insert per recipient, including a
    // backlog of many publications. Bind JSON to avoid per-key SQL parameters.
    async existingKeys(keys) {
      await ensureSchema();
      const rows = await execute(db.prepare(
        "SELECT key FROM bot_state WHERE key IN (SELECT value FROM json_each(?)) " +
        "AND (expires_at IS NULL OR expires_at > ?)"
      ).bind(JSON.stringify(keys), now()), "all");
      return new Set(rows.results.map(row => row.key));
    },

    // SQLite serializes the conditional upsert across Worker isolates.
    async acquireLease(key,ttlMs) {
      await ensureSchema();
      const token=crypto.randomUUID(), start=now();
      const row=await execute(db.prepare(
        "INSERT INTO bot_state (key,value,expires_at) VALUES (?,?,?) "+
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at "+
        "WHERE bot_state.expires_at<=? RETURNING value"
      ).bind(key,token,start+ttlMs,start), "first");
      if(!row)throw Error("Notification delivery busy");
      return {key,token};
    },

    async releaseLease({key,token}) {
      await ensureSchema();
      await execute(db.prepare("DELETE FROM bot_state WHERE key=? AND value=?").bind(key,token), "run");
    },

    // Commit the digest and permanent markers in one statement. A stale
    // lease holder must never overwrite the next owner's delivery.
    async markDelivered({key,token},keys,digestKey,digest,batch=null) {
      await ensureSchema();
      const time=now();
      const result=await execute(db.prepare(
        "INSERT OR REPLACE INTO bot_state (key,value,expires_at) "+
        "SELECT entries.k,entries.v,entries.exp FROM ("+
        "SELECT value AS k,'1' AS v,NULL AS exp FROM json_each(?) "+
        "UNION ALL SELECT ?,?,? UNION ALL SELECT ?,?,NULL WHERE ? IS NOT NULL) AS entries "+
        "WHERE EXISTS (SELECT 1 FROM bot_state WHERE key=? AND value=? AND expires_at>?)"
      ).bind(JSON.stringify(keys),digestKey,JSON.stringify(digest),time+3600000,
        batch?.key??null,batch?.value??null,batch?.key??null,key,token,time), "run");
      if(result.meta.changes!==keys.length+1+(batch?1:0))throw Error("Notification lease expired");
    },

    // Staged chunks expire on interrupted uploads. Promote a complete set
    // and retire its predecessor atomically, even across concurrent requests.
    async publishContributors(root, head, old, ttlSeconds = null) {
      await ensureSchema();
      const keys = value => {
        const {generation,count} = JSON.parse(value);
        return JSON.stringify(Array.from({length:count},(_,i)=>root+generation+":"+i));
      };
      const key = root+"head";
      const next = keys(head);
      const previous = old ? keys(old) : "[]";
      const result = await db.batch([
        db.prepare("INSERT OR REPLACE INTO bot_state (key,value,expires_at) SELECT ?,?,? "+
          "WHERE (SELECT value FROM bot_state WHERE key=?) IS ? "+
          "AND (SELECT count(*) FROM bot_state WHERE key IN (SELECT value FROM json_each(?)) "+
          "AND expires_at>?)=json_array_length(?)").bind(key,head,ttlSeconds?now()+ttlSeconds*1000:null,key,old,next,now(),next),
        db.prepare("UPDATE bot_state SET expires_at=? WHERE key IN (SELECT value FROM json_each(?)) "+
          "AND (SELECT value FROM bot_state WHERE key=?)=?").bind(ttlSeconds?now()+ttlSeconds*1000:null,next,key,head),
        db.prepare("DELETE FROM bot_state WHERE key IN (SELECT value FROM json_each(?)) "+
          "AND key NOT IN (SELECT value FROM json_each(?)) "+
          "AND (SELECT value FROM bot_state WHERE key=?)=?").bind(previous,next,key,head)
      ]);
      if(result[0].meta.changes!==1)throw Error("Incomplete or stale contributor snapshot");
    },

    async put(key, value, options = {}) {
      await putToD1(key, value, options?.expirationTtl);
    },

    async delete(key) {
      await ensureSchema();
      await execute(db.prepare("DELETE FROM bot_state WHERE key = ?")
        .bind(key), "run");
    },

    // Keyset pagination keeps each subscriber batch bounded.
    async list({ prefix = "", limit = 1000, cursor = null, includeValues = false } = {}) {
      await ensureSchema();
      // Use a single lower bound so SQLite seeks past the cursor instead
      // of scanning from the start of the prefix on every page.
      const resume = Boolean(cursor) && cursor.startsWith(prefix);
      const columns = includeValues ? "key, value" : "key";
      let lower = resume || !prefix ? "key > ?" : "key >= ?";
      // Let SQLite compare out-of-prefix cursors using its key collation.
      const bounds = [resume ? cursor : prefix];
      if (cursor && !resume) {
        lower += " AND key > ?";
        bounds.push(cursor);
      }
      const rows = await execute(db.prepare(
        `SELECT ${columns} FROM bot_state WHERE ${lower} AND key < ? AND substr(key, 1, length(?)) = ? ` +
        "AND (expires_at IS NULL OR expires_at > ?) ORDER BY key LIMIT ?"
      ).bind(...bounds, prefix + String.fromCodePoint(0x10ffff), prefix, prefix,
        now(), limit + 1), "all");
      const pageNames = rows.results.slice(0, limit).map(row => row.key);
      const complete = rows.results.length <= limit;
      return {
        keys: pageNames.map((name, i) => includeValues ? { name, value: rows.results[i].value } : { name }),
        list_complete: complete,
        cursor: complete ? null : pageNames.at(-1)
      };
    }
  };
}
