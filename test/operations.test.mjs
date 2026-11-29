import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { newBatch } from '../domain.mjs';
import { openStore } from '../store-sqlite.mjs';

const item = { name: 'Milk', estimate: 4000, willing: true, store: 'Instamart', quantity: 1, link: 'https://instamart.in/' };

async function unusedPort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

test('a single-document database migrates into tables without losing data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cartbatch-migrate-'));
  try {
    const path = join(dir, 'cartbatch.sqlite');
    const user = { id: 'u1', name: 'Maya', email: 'maya@ridgeway.example', domain: 'ridgeway.example', supabaseId: 'sb-1' };
    const batch = newBatch(user, item, 15);
    const legacy = new DatabaseSync(path);
    legacy.exec('CREATE TABLE app_state (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
    legacy.prepare('INSERT INTO app_state VALUES (1, ?)').run(JSON.stringify({
      users: { u1: user }, sessions: { s1: { userId: 'u1', until: Date.now() + 60_000 } },
      batches: { [batch.id]: batch }, seeded: true,
    }));
    legacy.close();

    const store = openStore(path);
    assert.equal(store.user('u1').supabaseId, 'sb-1');
    assert.equal(store.sessionUser('s1', Date.now()).id, 'u1');
    assert.equal(store.batch(batch.id).members[0].item.name, 'Milk');
    assert.deepEqual(store.feed('ridgeway.example', 'u1', Date.now(), 10).map(entry => entry.id), [batch.id]);
    assert.equal(store.feed('lakeview.example', 'u2', Date.now(), 10).length, 0);
    assert.ok(store.flag('seeded'));
    store.close();
    // Reopening a migrated database is a no-op.
    openStore(path).close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('housekeeping removes expired sessions and inactive batches with their receipts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cartbatch-purge-'));
  try {
    const store = openStore(join(dir, 'cartbatch.sqlite'));
    const user = store.addUser('maya@ridgeway.example', 'Maya');
    const old = newBatch(user, item, 15);
    old.createdAt = old.messages[0].at = Date.now() - 100 * 86_400_000;
    const fresh = newBatch(user, item, 15);
    store.saveBatch(old);
    store.saveBatch(fresh);
    store.putScreenshot('shot', old.id, 'image/png', Buffer.from('png'));
    store.createSession('expired', user.id, Date.now() - 1);
    store.createSession('live', user.id, Date.now() + 60_000);

    assert.deepEqual(store.purge(Date.now(), Date.now() - 90 * 86_400_000), { sessions: 1, batches: 1 });
    assert.equal(store.batch(old.id), null);
    assert.equal(store.getScreenshot('shot', old.id), null);
    assert.ok(store.batch(fresh.id));
    assert.equal(store.sessionUser('live', Date.now()).id, user.id);
    store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('health check, proxy-aware rate limits and graceful shutdown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cartbatch-ops-'));
  const port = await unusedPort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs', '--demo'], {
    env: { ...process.env, PORT: String(port), CARTBATCH_DATA: dir, CARTBATCH_HOST: '127.0.0.1',
      CARTBATCH_ORIGIN: origin, CARTBATCH_TRUST_PROXY: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await once(child.stdout, 'data');
    assert.equal((await fetch(`${origin}/healthz`)).status, 200);

    const send = (n, ip) => fetch(`${origin}/api/auth/code`, {
      method: 'POST', body: JSON.stringify({ email: `student${n}@ridgeway.example` }),
      headers: { origin, 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.9, ${ip}` },
    });
    for (let n = 0; n < 30; n++) assert.equal((await send(n, '198.51.100.1')).status, 200);
    assert.equal((await send(30, '198.51.100.1')).status, 429);
    // A different student behind the same proxy keeps their own allowance.
    assert.equal((await send(31, '198.51.100.2')).status, 200);

    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const [code] = await exited;
    assert.equal(code, 0);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
