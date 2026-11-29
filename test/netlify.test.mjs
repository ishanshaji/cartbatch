// Runs the Netlify function end to end against an in-memory stand-in for the Supabase APIs it calls
// (PostgREST, Storage and Auth), including concurrent edits to one batch.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

const supabaseUrl = 'https://cartbatch-test.supabase.co';
const secretKey = 'sb_secret_test';
const site = 'https://cartbatch-test.netlify.app';
const receipt = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZ0AAAAASUVORK5CYII=';

function fakeSupabase() {
  const tables = { cartbatch_university_requests: [], cartbatch_users: [], cartbatch_sessions: [], cartbatch_batches: [], cartbatch_rate_limits: [], cartbatch_meta: [] };
  const unique = { cartbatch_users: ['id', 'email', 'supabase_id'], cartbatch_sessions: ['id'], cartbatch_batches: ['id'], cartbatch_meta: ['key'] };
  const files = new Map();
  const stats = { conflicts: 0 };
  const reply = (status, body, headers = {}) => new Response(body === undefined ? null : typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body), { status, headers });
  const clone = value => structuredClone(value);

  function matches(row, params) {
    for (const [key, value] of params) {
      if (['select', 'order', 'limit', 'on_conflict'].includes(key)) continue;
      if (key === 'or') {
        const [, now, user] = value.match(/^\(and\(status\.eq\.open,expires_at\.gt\.(\d+)\),member_ids\.cs\.\{([^}]+)\}\)$/);
        if (!(row.status === 'open' && row.expires_at > Number(now) || row.member_ids.includes(user))) return false;
        continue;
      }
      const [op, ...rest] = value.split('.');
      const operand = rest.join('.');
      if (op === 'eq' && String(row[key]) !== operand) return false;
      if (op === 'gt' && !(Number(row[key]) > Number(operand))) return false;
      if (op === 'is' && operand === 'null' && row[key] != null) return false;
    }
    return true;
  }

  function project(table, row, select) {
    if (!select || select === '*') return clone(row);
    if (select === 'user:cartbatch_users(*)') return { user: clone(tables.cartbatch_users.find(user => user.id === row.user_id)) };
    return Object.fromEntries(select.split(',').map(column => [column, clone(row[column])]));
  }

  function insert(table, body, params, prefer) {
    const rows = [].concat(body);
    const created = [];
    for (const row of rows) {
      const clash = tables[table].find(existing => (unique[table] ?? []).some(column => row[column] != null && existing[column] === row[column]));
      if (clash) {
        if (prefer.includes('ignore-duplicates')) continue;
        if (prefer.includes('merge-duplicates')) { Object.assign(clash, row); created.push(clash); continue; }
        return reply(409, { message: 'duplicate key' });
      }
      const stored = { rev: table === 'cartbatch_batches' ? 1 : undefined, ...clone(row) };
      tables[table].push(stored);
      created.push(stored);
    }
    return prefer.includes('return=representation') ? reply(201, created.map(row => clone(row))) : reply(201);
  }

  async function handle(url, options) {
    await new Promise(resolve => setImmediate(resolve)); // let concurrent requests interleave
    const path = url.pathname;
    const method = options.method ?? 'GET';
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
    const prefer = options.headers?.Prefer ?? '';
    if (path.startsWith('/auth/v1/')) {
      if (path.endsWith('/otp')) return reply(200, {});
      if (body.token !== '123456') return reply(403, { error_code: 'otp_expired' });
      const id = createHash('sha256').update(body.email).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');
      return reply(200, { user: { id, email: body.email, email_confirmed_at: new Date().toISOString() } });
    }
    assert.equal(options.headers.apikey, secretKey);
    if (path.startsWith('/storage/v1/')) {
      const listing = path.match(/^\/storage\/v1\/object\/list\/cartbatch-receipts$/);
      if (listing) {
        return reply(200, [...files.keys()].filter(key => key.startsWith(`${body.prefix}/`)).map(key => ({ name: key.split('/')[1] })));
      }
      if (method === 'DELETE') { for (const key of body.prefixes) files.delete(key); return reply(200, []); }
      const key = path.replace(/^\/storage\/v1\/object\/(?:authenticated\/)?cartbatch-receipts\//, '');
      if (method === 'POST') { files.set(key, { mime: options.headers['Content-Type'], data: options.body }); return reply(200, { Key: key }); }
      const file = files.get(key);
      return file ? reply(200, file.data, { 'content-type': file.mime }) : reply(400, { error: 'not_found' });
    }
    const rpc = path.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1];
    if (rpc === 'cartbatch_hit') {
      const now = Date.now();
      let entry = tables.cartbatch_rate_limits.find(row => row.key === body.p_key);
      if (!entry) tables.cartbatch_rate_limits.push(entry = { key: body.p_key, count: 0, until: now + body.p_window_ms });
      if (entry.until <= now) Object.assign(entry, { count: 0, until: now + body.p_window_ms });
      entry.count++;
      return reply(200, entry.count <= body.p_limit);
    }
    if (rpc === 'cartbatch_purge') {
      const before = tables.cartbatch_sessions.length;
      tables.cartbatch_sessions = tables.cartbatch_sessions.filter(row => row.until > body.p_now_ms);
      const removed = before - tables.cartbatch_sessions.length;
      const gone = body.p_before_ms > 0 ? tables.cartbatch_batches.filter(row => row.updated_at < body.p_before_ms) : [];
      tables.cartbatch_batches = tables.cartbatch_batches.filter(row => !gone.includes(row));
      return reply(200, [...gone.map(row => ({ batch_id: row.id, sessions: removed })), { batch_id: null, sessions: removed }]);
    }
    const table = path.match(/^\/rest\/v1\/(\w+)$/)[1];
    const params = [...url.searchParams];
    if (method === 'POST') return insert(table, body, params, prefer);
    let rows = tables[table].filter(row => matches(row, params));
    if (method === 'PATCH') {
      if (table === 'cartbatch_batches' && !rows.length) stats.conflicts++;
      for (const row of rows) Object.assign(row, clone(body));
      return reply(200, prefer.includes('return=representation') ? rows.map(row => clone(row)) : undefined);
    }
    if (method === 'DELETE') {
      tables[table] = tables[table].filter(row => !rows.includes(row));
      return reply(204);
    }
    if (url.searchParams.get('order') === 'updated_at.desc') rows = rows.toSorted((a, b) => b.updated_at - a.updated_at);
    const limit = Number(url.searchParams.get('limit') || Infinity);
    return reply(200, rows.slice(0, limit).map(row => project(table, row, url.searchParams.get('select'))));
  }

  return {
    tables, files, stats,
    fetch: async (input, options = {}) => {
      const url = new URL(input);
      assert.equal(url.origin, supabaseUrl, `unexpected outbound request to ${url.origin}`);
      return handle(url, options);
    },
  };
}

test('Netlify function runs the full checkout on Supabase storage', async () => {
  const supabase = fakeSupabase();
  globalThis.fetch = supabase.fetch;
  Object.assign(process.env, {
    URL: site, CARTBATCH_CAMPUSES: '{"manit.ac.in":"MANIT","stu.manit.ac.in":"MANIT"}',
    SUPABASE_URL: supabaseUrl, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', SUPABASE_SECRET_KEY: secretKey,
  });
  const { default: api } = await import('../netlify/functions/api.mjs');
  const { default: housekeeping } = await import('../netlify/functions/housekeeping.mjs');

  async function call(path, { body, cookie, status = 200, ip = '198.51.100.7' } = {}) {
    const response = await api(new Request(`${site}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { origin: site, 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), { ip });
    const type = response.headers.get('content-type') ?? '';
    const content = type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, status, `${path}: ${JSON.stringify(content)}`);
    return { content, cookie: response.headers.get('set-cookie')?.split(';')[0], headers: response.headers };
  }
  async function signIn(name, domain = 'manit.ac.in') {
    const email = `${name.toLowerCase()}@${domain}`;
    await call('/api/auth/code', { body: { email } });
    await call('/api/auth/verify', { body: { email, name, code: '000000' }, status: 400 });
    const session = await call('/api/auth/verify', { body: { email, name, code: '123456' } });
    assert.match(session.cookie, /^__Host-cartbatchSession=/);
    return { cookie: session.cookie, id: session.content.user.id };
  }
  const item = (name, estimate, willing = false) => ({ name, estimate, willing, store: 'Instamart', quantity: 1, link: 'https://instamart.in/' });

  assert.equal((await call('/healthz')).content.ok, true);
  await call('/api/feed', { status: 401 });
  const refused = await call('/api/auth/code', { body: { email: 'someone@gmail.com' }, status: 403 });
  assert.equal(refused.content.code, 'campus_unavailable');
  assert.deepEqual((await call('/api/config')).content.campuses, [{ id: 'manit', name: 'MANIT' }]);

  // Requests for new universities are stored without signing in, and are rate-limited.
  await call('/api/requests', { body: { university: 'IIT Bombay', email: 'Someone@IITB.ac.in' }, ip: '192.0.2.50' });
  await call('/api/requests', { body: { university: 'NIT Trichy', email: '' }, ip: '192.0.2.50' });
  await call('/api/requests', { body: { university: '', email: '' }, ip: '192.0.2.50', status: 400 });
  await call('/api/requests', { body: { university: 'X', email: 'not-an-email' }, ip: '192.0.2.50', status: 400 });
  await call('/api/requests', { body: { university: 'Y' }, ip: '192.0.2.50' });
  await call('/api/requests', { body: { university: 'Z' }, ip: '192.0.2.50', status: 429 });
  assert.deepEqual(supabase.tables.cartbatch_university_requests.map(row => [row.university, row.email]),
    [['IIT Bombay', 'someone@iitb.ac.in'], ['NIT Trichy', null], ['Y', null]]);
  const maya = await signIn('Maya');
  const kiran = await signIn('Kiran');
  // A returning student keeps their account.
  assert.equal((await signIn('Maya')).id, maya.id);
  assert.equal(supabase.tables.cartbatch_users.length, 2);

  // Profile: students see their own email and can rename themselves.
  assert.equal((await call('/api/config', { cookie: maya.cookie })).content.user.email, 'maya@manit.ac.in');
  assert.equal((await call('/api/profile', { cookie: maya.cookie, body: { name: 'Maya R' } })).content.user.name, 'Maya R');
  await call('/api/profile', { cookie: maya.cookie, body: { name: '' }, status: 400 });
  await call('/api/profile', { body: { name: 'Nobody' }, status: 401 });
  assert.equal((await call('/api/config', { cookie: maya.cookie })).content.user.name, 'Maya R');
  await call('/api/profile', { cookie: maya.cookie, body: { name: 'Maya' } });
  const created = (await call('/api/batches', { cookie: maya.cookie, body: item('Milkshake', 6000, true) })).content;
  // Student-mail and staff-mail addresses share the MANIT feed.
  const student = await signIn('Arjun', 'stu.manit.ac.in');
  assert.ok((await call('/api/feed', { cookie: student.cookie })).content.open.some(batch => batch.id === created.id));
  const path = `/api/batches/${created.id}`;
  assert.ok((await call('/api/feed', { cookie: kiran.cookie })).content.open.some(batch => batch.id === created.id));
  await call(`${path}/join`, { cookie: kiran.cookie, body: item('Chips', 4000) });
  assert.ok((await call('/api/feed', { cookie: kiran.cookie })).content.mine.some(batch => batch.id === created.id));

  // Concurrent messages from both members: optimistic locking must keep every one of them.
  await Promise.all(Array.from({ length: 6 }, (_, n) =>
    call(`${path}/message`, { cookie: n % 2 ? maya.cookie : kiran.cookie, body: { text: `hello ${n}` } })));
  const messages = (await call(path, { cookie: maya.cookie })).content.messages.map(message => message.text);
  for (let n = 0; n < 6; n++) assert.ok(messages.includes(`hello ${n}`), `message ${n} was lost`);
  assert.ok(supabase.stats.conflicts > 0, 'expected the concurrent writes to collide at least once');

  const checkout = { screenshot: receipt, split: 'equal', payment: 'Cash on delivery', discount: 0, total: 13000,
    subtotals: { [maya.id]: 6000, [kiran.id]: 4000 }, fees: [{ label: 'Delivery', amount: 2000 }, { label: 'Handling', amount: 1000 }] };
  const quote = (await call(`${path}/quote`, { cookie: maya.cookie, body: checkout })).content.quote;
  assert.equal(supabase.files.size, 1);
  const image = await call(`${path}/screenshot/${quote.screenshot}`, { cookie: kiran.cookie });
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.ok(image.content.length > 30);
  await call(`${path}/approve`, { cookie: kiran.cookie, body: { version: quote.version } });
  const approved = (await call(`${path}/approve`, { cookie: maya.cookie, body: { version: quote.version } })).content;
  assert.equal(approved.approved, true);
  assert.deepEqual(approved.quote.shares.map(share => share.amount), [7500, 5500]);
  await call(`${path}/ordered`, { cookie: maya.cookie, body: { version: quote.version, pickup: 'Library' } });

  // Rate limits are shared through the database, keyed by the client IP Netlify reports.
  for (let n = 0; n < 30; n++) await call('/api/auth/code', { body: { email: `s${n}@manit.ac.in` }, ip: '203.0.113.1' });
  await call('/api/auth/code', { body: { email: 's30@manit.ac.in' }, ip: '203.0.113.1', status: 429 });
  await call('/api/auth/code', { body: { email: 's31@manit.ac.in' }, ip: '203.0.113.2' });

  // Wrong hostnames and cross-site posts are refused.
  const foreign = await api(new Request('https://evil.example/api/feed', { headers: { cookie: maya.cookie } }), { ip: '1.1.1.1' });
  assert.equal(foreign.status, 403);
  const crossSite = await api(new Request(`${site}/api/batches`, {
    method: 'POST', headers: { cookie: maya.cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}',
  }), { ip: '1.1.1.1' });
  assert.equal(crossSite.status, 403);

  await call('/api/auth/logout', { cookie: kiran.cookie, body: {} });
  await call('/api/feed', { cookie: kiran.cookie, status: 401 });

  // Housekeeping deletes inactive batches together with their receipts.
  supabase.tables.cartbatch_batches[0].updated_at = Date.now() - 200 * 86_400_000;
  await housekeeping();
  assert.equal(supabase.tables.cartbatch_batches.length, 0);
  assert.equal(supabase.files.size, 0);
});
