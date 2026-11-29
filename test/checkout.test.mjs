import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeQuote } from '../domain.mjs';

const receipt = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZ0AAAAASUVORK5CYII=';
const item = (name, estimate, willing = false) => ({
  name, estimate, willing, store: 'Instamart', quantity: 1, link: 'https://instamart.in/',
});

async function unusedPort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}

test('university isolation, checkout revisions, payment and pickup persist', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'cartbatch-test-'));
  const port = await unusedPort();
  const origin = `http://127.0.0.1:${port}`;
  let instanceDirectory = dataDir;
  let child;
  async function start() {
    child = spawn(process.execPath, ['server.mjs', '--demo'], {
      env: { ...process.env, PORT: String(port), CARTBATCH_DATA: instanceDirectory, CARTBATCH_HOST: '127.0.0.1', CARTBATCH_ORIGIN: origin },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(([code]) => { throw new Error(`Demo server exited (${code}).`); }),
    ]);
  }
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  async function request(path, { body, cookie, account, status = 200 } = {}) {
    const result = await fetch(`${origin}/api${path}`, {
      method: body === undefined ? 'GET' : 'POST', headers: {
        ...(cookie ? { cookie } : {}), ...(account ? { 'x-cartbatch-account': account } : {}),
        ...(body === undefined ? {} : { origin, 'content-type': 'application/json' }),
      }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const content = result.headers.get('content-type').includes('application/json') ? await result.json() : await result.arrayBuffer();
    assert.equal(result.status, status, `${path}: ${JSON.stringify(content)}`);
    return { content, cookie: result.headers.get('set-cookie')?.split(';')[0] };
  }
  async function signIn(name, domain) {
    const email = `${name.toLowerCase()}@${domain}`;
    const { content } = await request('/auth/code', { body: { email } });
    await request('/auth/verify', { body: { email, name, code: content.demoCode === '000000' ? '000001' : '000000' }, status: 400 });
    const session = await request('/auth/verify', { body: { email, name, code: content.demoCode } });
    await request('/auth/verify', { body: { email, name, code: content.demoCode }, status: 400 });
    return { cookie: session.cookie, id: session.content.user.id };
  }
  try {
    await start();
    await request('/feed', { status: 401 });
    await request('/auth/code', { body: { email: 'user@gmail.com' }, status: 403 });
    await request('/auth/code', { body: { email: 'user@sub.ridgeway.example' }, status: 403 });
    const maya = await signIn('Maya', 'ridgeway.example');
    const kiran = await signIn('Kiran', 'ridgeway.example');
    const dev = await signIn('Dev', 'ridgeway.example');
    const isha = await signIn('Isha', 'lakeview.example');
    const m = { cookie: maya.cookie }, k = { cookie: kiran.cookie }, d = { cookie: dev.cookie }, i = { cookie: isha.cookie };
    const created = await request('/batches', { ...m, body: item('Test groceries', 6000, true) });
    const path = `/batches/${created.content.id}`;
    await request(`${path}/quote`, { body: {}, status: 401 });
    assert.equal(created.content.hostId, maya.id);
    assert.ok((await request('/feed', k)).content.open.some(batch => batch.id === created.content.id));
    assert.ok(!(await request('/feed', i)).content.open.some(batch => batch.id === created.content.id));
    await request(path, { ...d, status: 404 });
    await request(path, { ...i, status: 404 });
    await request(`${path}/join`, { ...i, body: item('Chocolate', 4000), status: 404 });
    await request(`${path}/join`, { ...k, body: item('Milkshake', 4000) });
    assert.equal((await request(path, k)).content.cartEstimate, 10000);
    await request(`${path}/claim`, { ...k, body: {}, status: 409 });
    await request(`${path}/message`, { ...k, body: { text: 'Meet by the library?' } });
    assert.ok((await request(path, m)).content.messages.some(message => message.text === 'Meet by the library?'));

    const checkout = { screenshot: receipt, split: 'equal', payment: 'Cash on delivery', discount: 0, total: 13000,
      subtotals: { [maya.id]: 6000, [kiran.id]: 4000 }, fees: [{ label: 'Delivery', amount: 2000 }, { label: 'Handling', amount: 1000 }] };
    await request(`${path}/quote`, { ...k, body: checkout, status: 403 });
    await request(`${path}/quote`, { ...m, body: { ...checkout, total: 13001 }, status: 400 });
    const first = (await request(`${path}/quote`, { ...m, body: checkout })).content.quote;
    const imagePath = `${path}/screenshot/${first.screenshot}`;
    assert.ok((await request(imagePath, k)).content.byteLength > 30);
    await request(imagePath, { ...d, status: 404 });
    await request(imagePath, { ...i, status: 404 });
    await request(`${path}/approve`, { ...k, body: { version: first.version } });
    await request(`${path}/ordered`, { ...m, body: { version: first.version, pickup: 'Library' }, status: 409 });

    const rain = { ...checkout, baseVersion: first.version, total: 16000,
      fees: [...checkout.fees, { label: 'Rain surge', amount: 3000 }] };
    await request(`${path}/quote`, { ...m, body: { ...rain, screenshot: null }, status: 400 });
    const revised = (await request(`${path}/quote`, { ...m, body: rain })).content.quote;
    assert.deepEqual(revised.approvals, []);
    assert.deepEqual(revised.shares.map(share => share.amount), [9000, 7000]);
    await request(`${path}/approve`, { ...k, body: { version: first.version }, status: 409 });
    await request(`${path}/change`, { ...k, body: { version: revised.version, text: 'Please split the rain fee differently.' } });
    await request(`${path}/approve`, { ...m, body: { version: revised.version }, status: 409 });
    const third = (await request(`${path}/quote`, { ...m, body: {
      ...rain, baseVersion: revised.version, screenshot: null, split: 'custom', shares: { [maya.id]: 9500, [kiran.id]: 6500 },
    } })).content.quote;
    await request(`${path}/approve`, { ...k, body: { version: third.version } });
    await request(`${path}/approve`, { ...m, account: kiran.id, body: { version: third.version }, status: 409 });
    const approved = (await request(`${path}/approve`, { ...m, body: { version: third.version } })).content;
    assert.equal(approved.approved, true);
    await request(`${path}/ordered`, { ...m, body: { version: third.version, pickup: 'Outside the library' } });
    await request(`${path}/ready`, { ...m, body: {} });
    await request(`${path}/report`, { ...k, body: { kind: 'Missing or incorrect item', text: 'One item was substituted.' } });
    const complete = (await request(`${path}/handoff`, { ...m, body: { userId: kiran.id, paid: true } })).content;
    assert.equal(complete.status, 'complete');
    assert.equal(complete.members.find(member => member.userId === kiran.id).paid, true);

    await stop();
    await start();
    assert.equal((await request(path, m)).content.status, 'complete');
    const backup = spawnSync(process.execPath, ['backup.mjs', '--demo'], { env: { ...process.env, CARTBATCH_DATA: dataDir }, encoding: 'utf8' });
    assert.equal(backup.status, 0, backup.stderr);
    const [snapshot] = await readdir(join(dataDir, 'backups'));
    instanceDirectory = join(dataDir, 'restore');
    await mkdir(instanceDirectory);
    await copyFile(join(dataDir, 'backups', snapshot, 'demo.sqlite'), join(instanceDirectory, 'demo.sqlite'));
    await stop();
    await start();
    await request(path, { ...m, status: 401 });
    m.cookie = (await signIn('Maya', 'ridgeway.example')).cookie;
    k.cookie = (await signIn('Kiran', 'ridgeway.example')).cookie;
    d.cookie = (await signIn('Dev', 'ridgeway.example')).cookie;
    const restored = (await request(path, m)).content;
    assert.equal(restored.status, 'complete');
    assert.equal(restored.quote.total, 16000);
    assert.equal(restored.quote.approvals.length, 2);
    assert.ok((await request(imagePath, k)).content.byteLength > 30);
    const second = await request('/batches', { ...m, body: item('Second order', 6000, true) });
    const secondPath = `/batches/${second.content.id}`;
    await request(`${secondPath}/join`, { ...k, body: item('Milkshake', 4000) });
    const old = (await request(`${secondPath}/quote`, { ...m, body: checkout })).content.quote;
    await request(`${secondPath}/leave`, { ...k, body: {} });
    await request(`${secondPath}/join`, { ...d, body: item('Chips', 4000) });
    const oldReceipt = `${secondPath}/screenshot/${old.screenshot}`;
    await request(oldReceipt, { ...d, status: 404 });
    await request(oldReceipt, { ...k, status: 404 });
    await request(oldReceipt, m);
  } finally {
    await stop();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('production startup rejects demo, insecure origins, and unconfigured sign-in', () => {
  const base = { ...process.env, NODE_ENV: 'production', CARTBATCH_HOST: '127.0.0.1',
    CARTBATCH_CAMPUSES: '{"manit.ac.in":"MANIT"}', SUPABASE_URL: '', SUPABASE_PUBLISHABLE_KEY: '', RESEND_API_KEY: '' };
  for (const [origin, args, reason] of [
    ['https://campus.example', ['--demo'], /real email sign-in/],
    ['http://campus.example', [], /public HTTPS origin/],
    ['https://campus.example', [], /email provider/],
  ]) {
    const run = spawnSync(process.execPath, ['server.mjs', ...args], {
      env: { ...base, CARTBATCH_ORIGIN: origin }, encoding: 'utf8', timeout: 3000,
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, reason);
  }
});

test('discounts and odd paise reconcile for equal and custom splits', () => {
  const batch = {
    currentVersion: null,
    members: ['a', 'b', 'c'].map(userId => ({ userId, name: userId, item: { name: 'Item' } })), quotes: [],
  };
  const body = { split: 'equal', payment: 'Cash on delivery', subtotals: { a: 100, b: 200, c: 300 }, fees: [],
    discount: 2, total: 598 };
  assert.deepEqual(makeQuote(batch, body, 'screenshot').shares.map(share => share.amount), [100, 199, 299]);
  assert.throws(() => makeQuote(batch, { ...body, split: 'custom', shares: { a: 100, b: 200, c: 300 } }, 'screenshot'), /add up exactly/);
});
