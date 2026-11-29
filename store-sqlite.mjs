import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const schemaVersion = 2;

const updatedAt = batch => batch.messages.at(-1)?.at ?? batch.createdAt;

// Normalized storage: one row per user, session and batch, so a request only reads and writes what it touches.
export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, domain TEXT NOT NULL, supabase_id TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, until INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_by_until ON sessions(until);
    CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS batches (
      id TEXT PRIMARY KEY, domain TEXT NOT NULL, status TEXT NOT NULL,
      expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS batches_by_feed ON batches(domain, status, expires_at);
    CREATE INDEX IF NOT EXISTS batches_by_activity ON batches(updated_at);
    CREATE TABLE IF NOT EXISTS batch_members (batch_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (batch_id, user_id));
    CREATE INDEX IF NOT EXISTS batch_members_by_user ON batch_members(user_id);
    CREATE TABLE IF NOT EXISTS screenshots (id TEXT PRIMARY KEY, batch TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS screenshots_by_batch ON screenshots(batch);
    CREATE TABLE IF NOT EXISTS university_requests (
      id TEXT PRIMARY KEY, university TEXT NOT NULL, email TEXT, created_at INTEGER NOT NULL
    );
  `);

  const q = {
    meta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    setMeta: db.prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    userById: db.prepare('SELECT id, email, name, domain, supabase_id AS supabaseId FROM users WHERE id = ?'),
    userByEmail: db.prepare('SELECT id, email, name, domain, supabase_id AS supabaseId FROM users WHERE email = ?'),
    userBySupabase: db.prepare('SELECT id FROM users WHERE supabase_id = ?'),
    insertUser: db.prepare('INSERT INTO users (id, email, name, domain, supabase_id) VALUES (?, ?, ?, ?, ?)'),
    linkSupabase: db.prepare('UPDATE users SET supabase_id = ? WHERE id = ?'),
    session: db.prepare('SELECT user_id AS userId FROM sessions WHERE id = ? AND until > ?'),
    insertSession: db.prepare('INSERT OR REPLACE INTO sessions VALUES (?, ?, ?)'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
    purgeSessions: db.prepare('DELETE FROM sessions WHERE until <= ?'),
    batch: db.prepare('SELECT data FROM batches WHERE id = ?'),
    upsertBatch: db.prepare(`INSERT INTO batches VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
      status = excluded.status, expires_at = excluded.expires_at, updated_at = excluded.updated_at, data = excluded.data`),
    clearMembers: db.prepare('DELETE FROM batch_members WHERE batch_id = ?'),
    addMember: db.prepare('INSERT OR IGNORE INTO batch_members VALUES (?, ?)'),
    feed: db.prepare(`SELECT data FROM batches WHERE domain = ? AND (
        (status = 'open' AND expires_at > ?) OR id IN (SELECT batch_id FROM batch_members WHERE user_id = ?)
      ) ORDER BY updated_at DESC LIMIT ?`),
    staleBatches: db.prepare('SELECT id FROM batches WHERE updated_at < ?'),
    deleteBatch: db.prepare('DELETE FROM batches WHERE id = ?'),
    deleteScreenshots: db.prepare('DELETE FROM screenshots WHERE batch = ?'),
    putScreenshot: db.prepare('INSERT INTO screenshots VALUES (?, ?, ?, ?)'),
    getScreenshot: db.prepare('SELECT mime, data FROM screenshots WHERE id = ? AND batch = ?'),
  };

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function saveBatch(batch) {
    q.upsertBatch.run(batch.id, batch.domain, batch.status, batch.expiresAt, updatedAt(batch), JSON.stringify(batch));
    q.clearMembers.run(batch.id);
    for (const member of batch.members) q.addMember.run(batch.id, member.userId);
  }

  // Version 1 kept everything in a single JSON document. Move it into tables once, atomically.
  const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'app_state'").get();
  if (legacy) transaction(() => {
    const row = db.prepare('SELECT data FROM app_state WHERE id = 1').get();
    if (row) {
      const old = JSON.parse(row.data);
      for (const user of Object.values(old.users ?? {})) {
        q.insertUser.run(user.id, user.email, user.name, user.domain, user.supabaseId ?? null);
      }
      for (const [id, session] of Object.entries(old.sessions ?? {})) q.insertSession.run(id, session.userId, session.until);
      for (const batch of Object.values(old.batches ?? {})) saveBatch(batch);
      if (old.seeded) q.setMeta.run('seeded', '1');
    }
    db.exec('DROP TABLE app_state');
  });
  q.setMeta.run('schema', String(schemaVersion));

  const attempts = new Map();
  const userFromSession = db.prepare(`SELECT u.id, u.email, u.name, u.domain, u.supabase_id AS supabaseId
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.until > ?`);

  return {
    transaction,
    ping: () => db.prepare('SELECT 1 AS ok').get().ok === 1,
    flag: key => q.meta.get(key)?.value === '1',
    setFlag: key => { q.setMeta.run(key, '1'); },

    user: id => q.userById.get(id) ?? null,
    addUser(email, name) {
      const existing = q.userByEmail.get(email);
      if (existing) return existing;
      const user = { id: randomUUID(), email, name, domain: email.split('@')[1], supabaseId: null };
      q.insertUser.run(user.id, user.email, user.name, user.domain, null);
      return user;
    },
    updateUserName: (id, name) => { db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id); },
    supabaseOwner: supabaseId => q.userBySupabase.get(supabaseId)?.id ?? null,
    linkSupabase: (userId, supabaseId) => { q.linkSupabase.run(supabaseId, userId); },

    sessionUser: (id, now) => (id && userFromSession.get(id, now)) || null,
    createSession: (id, userId, until) => { q.insertSession.run(id, userId, until); },
    deleteSession: id => { q.deleteSession.run(id); },

    batch: id => { const row = q.batch.get(id); return row ? JSON.parse(row.data) : null; },
    createBatch: batch => transaction(() => saveBatch(batch)),
    saveBatch,
    // Runs `work` on the stored batch and saves the result atomically. `work` may throw to abort.
    updateBatch: (id, work) => transaction(() => {
      const row = q.batch.get(id);
      const batch = row ? JSON.parse(row.data) : null;
      const result = work(batch);
      saveBatch(batch);
      return result;
    }),
    feed: (domain, userId, now, limit) => q.feed.all(domain, now, userId, limit).map(row => JSON.parse(row.data)),

    putScreenshot: (id, batch, mime, data) => { q.putScreenshot.run(id, batch, mime, data); },
    getScreenshot: (id, batch) => q.getScreenshot.get(id, batch) ?? null,

    addUniversityRequest: ({ id, university, email, createdAt }) => {
      db.prepare('INSERT INTO university_requests VALUES (?, ?, ?, ?)').run(id, university, email, createdAt);
    },

    // Fixed-window counter. Kept in memory: the local server is a single process.
    hit(key, limit, window) {
      const now = Date.now();
      for (const [id, entry] of attempts) if (entry.until <= now) attempts.delete(id);
      const entry = attempts.get(key) ?? { count: 0, until: now + window };
      if (entry.count >= limit) return false;
      entry.count++;
      attempts.set(key, entry);
      return true;
    },

    // Removes expired sessions and batches with no activity since `before`, including their receipts.
    purge(now, before) {
      return transaction(() => {
        const sessions = Number(q.purgeSessions.run(now).changes);
        const stale = before ? q.staleBatches.all(before) : [];
        for (const { id } of stale) {
          q.deleteScreenshots.run(id);
          q.clearMembers.run(id);
          q.deleteBatch.run(id);
        }
        return { sessions, batches: stale.length };
      });
    },
    close: () => db.close(),
  };
}
