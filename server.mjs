import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSupabaseAuth } from './supabase-auth.mjs';
import { openStore } from './store.mjs';
import {
  allApproved, check, currentQuote, demoCampuses, demoPeople, feeNames, isMember, isOpen,
  makeQuote, memberFrom, newBatch, note, Problem, string, summary, view,
} from './domain.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const demo = process.argv.includes('--demo');
const supabase = !demo && (process.env.SUPABASE_URL || process.env.SUPABASE_PUBLISHABLE_KEY)
  ? createSupabaseAuth({ url: process.env.SUPABASE_URL, publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY })
  : null;
const port = Number(process.env.PORT || 4173);
const host = process.env.CARTBATCH_HOST || '127.0.0.1';
const publicUrl = new URL(process.env.CARTBATCH_ORIGIN || `http://localhost:${port}`);
const origin = publicUrl.origin;
function parseCampuses(text) {
  let value;
  try { value = JSON.parse(text || '{}'); } catch { value = null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Set CARTBATCH_CAMPUSES to a JSON object such as {"students.example.edu":"Example University"}.');
  }
  return value;
}
const campusEntries = demo ? demoCampuses : parseCampuses(process.env.CARTBATCH_CAMPUSES);
const campuses = new Map(Object.entries(campusEntries).map(([domain, name]) => [domain.trim().toLowerCase(), String(name)]));
const minutes = Math.max(1, Math.min(60, Math.trunc(Number(process.env.CARTBATCH_BATCH_MINUTES) || 15)));
const maxSize = Math.max(2, Math.min(4, Math.trunc(Number(process.env.CARTBATCH_BATCH_SIZE) || 4)));
const isLoopback = name => ['localhost', '127.0.0.1', '[::1]'].includes(name);
const localOnly = ['127.0.0.1', '::1'].includes(host) && isLoopback(publicUrl.hostname);
const production = process.env.NODE_ENV === 'production';
const trustProxy = ['1', 'true', 'yes'].includes(String(process.env.CARTBATCH_TRUST_PROXY).toLowerCase());
const retentionDays = Number(process.env.CARTBATCH_RETENTION_DAYS ?? 90);
if (!Number.isFinite(retentionDays) || retentionDays < 0) throw new Error('Set CARTBATCH_RETENTION_DAYS to 0 (keep forever) or a number of days.');
const accessLog = production || process.env.CARTBATCH_ACCESS_LOG === '1';
if (publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash || publicUrl.pathname !== '/' ||
    !['http:', 'https:'].includes(publicUrl.protocol)) throw new Error('Use a plain HTTP or HTTPS origin for CARTBATCH_ORIGIN.');
if (production || !localOnly) {
  if (demo || publicUrl.protocol !== 'https:' || isLoopback(publicUrl.hostname)) {
    throw new Error('Public CartBatch requires a public HTTPS origin and real email sign-in. Run the demo on loopback.');
  }
  if (!campuses.size || !(supabase || (process.env.RESEND_API_KEY && process.env.CARTBATCH_EMAIL_FROM))) {
    throw new Error('Configure the allowed campuses and an email provider before starting a public server.');
  }
}
if (demo && (!['127.0.0.1', '::1'].includes(host) || !isLoopback(new URL(origin).hostname))) {
  throw new Error('Demo is available on loopback only.');
}
const dataPath = resolve(process.env.CARTBATCH_DATA || join(root, 'data'), demo ? 'demo.sqlite' : 'cartbatch.sqlite');
mkdirSync(dirname(dataPath), { recursive: true });
const db = openStore(dataPath);

if (demo) db.transaction(() => {
  if (db.flag('seeded')) return;
  const [kiran, maya, dev, isha] = demoPeople.map(person => db.addUser(person.email, person.name));
  for (const [user, name, store, estimate, willing, notes] of [
    [maya, 'Strawberry milkshake', 'Instamart', 4000, true, 'Picking up by the library. Happy to host.'],
    [dev, 'Salted potato chips', 'Blinkit', 4500, false, 'Anyone else ordering before evening class?'],
    [kiran, 'Cold coffee', 'Instamart', 6500, false, 'One bottle for the study room.'],
    [isha, 'Chocolate biscuits', 'Blinkit', 3500, true, 'Pickup near the main gate.'],
  ]) {
    const link = store === 'Blinkit' ? 'https://blinkit.com/' : 'https://instamart.in/';
    const batch = newBatch(user, { name, store, estimate, willing, notes, link, quantity: 1 }, minutes);
    db.saveBatch(batch);
  }
  db.setFlag('seeded');
});

const secret = randomBytes(32);
const challenges = new Map();
const attempts = new Map();
const digest = value => createHash('sha256').update(value).digest('hex');
const codeHash = (email, code) => createHmac('sha256', secret).update(`${email}\n${code}`).digest();
const regularDomain = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i;
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9.-]+)$/i;
const sessionAge = 7 * 24 * 60 * 60;
const cookieName = publicUrl.protocol === 'https:' ? '__Host-cartbatchSession' : 'cartbatchSession';
const cookiePattern = new RegExp(`(?:^|; *)${cookieName}=([a-f0-9]{64})(?:;|$)`);
const publicUser = user => ({ id: user.id, name: user.name, domain: user.domain, campus: campuses.get(user.domain) });

// Behind a TLS proxy every request comes from the proxy; it appends the real peer to X-Forwarded-For.
function clientAddress(req) {
  const forwarded = trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim();
  return forwarded || req.socket.remoteAddress;
}

function rate(key, limit, window) {
  const now = Date.now();
  for (const [id, entry] of attempts) if (entry.until <= now) attempts.delete(id);
  const entry = attempts.get(key) ?? { count: 0, until: now + window };
  check(entry.count < limit, 429, 'Too many attempts. Try again in a few minutes.');
  entry.count++;
  attempts.set(key, entry);
}

function requestEmail(value) {
  const email = string(value, 254, 'your university email').toLowerCase();
  const match = email.match(emailPattern);
  check(match && regularDomain.test(match[1]) && campuses.has(match[1]), 403,
    'CartBatch isn’t available for this university email yet.');
  return email;
}

async function sendCode(req, res, body) {
  const email = requestEmail(body.email);
  rate(`send:${clientAddress(req)}`, 30, 600_000);
  rate(`send:${email}`, 5, 600_000);
  if (supabase) {
    await supabase.sendCode(email);
    return json(res, 200, { sent: true });
  }
  const now = Date.now();
  for (const [key, challenge] of challenges) if (challenge.expires <= now) challenges.delete(key);
  if (!demo) check(process.env.RESEND_API_KEY && process.env.CARTBATCH_EMAIL_FROM, 503,
    'University email delivery hasn’t been configured yet.');
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const pending = { hash: codeHash(email, code), tries: 0, expires: now + 600_000 };
  challenges.set(email, pending);
  if (!demo) {
    try {
      const result = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: process.env.CARTBATCH_EMAIL_FROM, to: [email], subject: 'Your CartBatch sign-in code',
          text: `Your CartBatch code is ${code}. It expires in 10 minutes.`,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!result.ok) throw new Error('Mail provider rejected the message.');
    } catch {
      if (challenges.get(email) === pending) challenges.delete(email);
      throw new Problem(502, 'Couldn’t send your code. Try again in a moment.');
    }
  }
  json(res, 200, demo ? { sent: true, demoCode: code } : { sent: true });
}

function sessionCookie(value, age) {
  const secure = origin.startsWith('https:') ? '; Secure' : '';
  return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`;
}

function sessionId(req) {
  const value = req.headers.cookie?.match(cookiePattern)?.[1];
  return value ? digest(value) : '';
}

function signedIn(req) {
  const userId = db.sessionUser(sessionId(req), Date.now());
  const user = userId && db.user(userId);
  return user && campuses.has(user.domain) ? user : null;
}

function requireAccount(req) {
  const user = signedIn(req);
  check(user, 401, 'Sign in with your university email.');
  const expected = req.headers['x-cartbatch-account'];
  if (expected && expected !== user.id) {
    const error = new Problem(409, 'Your signed-in account changed. Reload CartBatch.');
    error.code = 'account_changed';
    throw error;
  }
  return user;
}

async function verifyCode(req, res, body) {
  const email = requestEmail(body.email);
  const name = string(body.name, 40, 'your name');
  const code = string(body.code, 6, 'the six-digit code');
  rate(`verify:${clientAddress(req)}`, 80, 600_000);
  let supabaseId;
  if (supabase) {
    rate(`verify:${email}`, 12, 600_000);
    check(/^\d{6}$/.test(code), 400, 'Enter the six-digit code from your email.');
    supabaseId = await supabase.verifyCode(email, code);
  } else {
    const challenge = challenges.get(email);
    check(challenge && challenge.expires > Date.now() && challenge.tries < 5, 400, 'This code expired. Request a new one.');
    challenge.tries++;
    check(/^\d{6}$/.test(code) && timingSafeEqual(challenge.hash, codeHash(email, code)), 400, 'That code doesn’t match.');
    challenges.delete(email);
  }
  const value = randomBytes(32).toString('hex');
  const user = db.transaction(() => {
    const account = db.addUser(email, name);
    if (supabaseId) {
      const owner = db.supabaseOwner(supabaseId);
      const conflicting = account.supabaseId && account.supabaseId !== supabaseId || owner && owner !== account.id;
      check(!conflicting, 403, 'This email can’t be linked to your CartBatch account.');
      if (!account.supabaseId) db.linkSupabase(account.id, supabaseId);
    }
    const previous = sessionId(req);
    if (previous) db.deleteSession(previous);
    db.createSession(digest(value), account.id, Date.now() + sessionAge * 1000);
    return account;
  });
  res.setHeader('Set-Cookie', sessionCookie(value, sessionAge));
  json(res, 200, { user: publicUser(user) });
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req, limit) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 415, 'Send data as JSON.');
  check(Number(req.headers['content-length'] || 0) <= limit, 413, 'The upload is too large.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    check(bytes <= limit, 413, 'The upload is too large.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new Problem(400, 'This form contains invalid data.');
  }
}

function screenshotFrom(value) {
  check(typeof value === 'string' && value.length <= 5_600_000, 400, 'Upload a PNG, JPEG or WebP screenshot under 4 MB.');
  const match = value.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  check(match, 400, 'Upload a PNG, JPEG or WebP screenshot.');
  const [, mime, encoded] = match;
  const data = Buffer.from(encoded, 'base64');
  const valid = mime === 'image/png' ? data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) :
    mime === 'image/jpeg' ? data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) :
      data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP';
  check(valid && data.length > 20 && data.length <= 4 * 1024 * 1024, 400, 'Upload a valid screenshot under 4 MB.');
  return { id: randomUUID(), mime, data };
}

function findBatch(id, user) {
  const batch = db.batch(id);
  check(batch && batch.domain === user.domain, 404, 'This batch couldn’t be found.');
  return batch;
}

function storeBill(quote) {
  return JSON.stringify({
    items: quote.shares.map(({ userId, item, subtotal }) => ({ userId, item, subtotal })),
    fees: quote.fees.toSorted((a, b) => a.label.localeCompare(b.label) || a.amount - b.amount),
    total: quote.total, discount: quote.discount, payment: quote.payment,
  });
}

function mutateBatch(batch, user, action, body) {
  const mine = isMember(batch, user);
  const owner = batch.hostId === user.id;
  const editable = ['open', 'checkout'].includes(batch.status);
  check(action === 'join' || mine, 404, 'This batch couldn’t be found.');
  switch (action) {
    case 'join': {
      if (mine) return;
      check(isOpen(batch, maxSize), 409, 'This batch is no longer accepting requests.');
      const member = memberFrom(user, body, batch.store);
      batch.members.push(member);
      note(batch, `${user.name} joined with ${member.item.name}.`);
      break;
    }
    case 'claim':
      check(editable && (!batch.hostId || owner), 409, 'This batch already has a host.');
      if (owner) return;
      batch.members.find(member => member.userId === user.id).willing = true;
      batch.hostId = user.id;
      note(batch, `${user.name} is hosting this order.`);
      break;
    case 'leave': {
      check(editable, 409, 'The order has already been placed.');
      batch.members = batch.members.filter(member => member.userId !== user.id);
      if (owner) batch.hostId = null;
      if (batch.currentVersion !== null) note(batch, 'The group changed. A new checkout needs approval.');
      batch.currentVersion = null;
      batch.status = batch.members.length ? 'open' : 'closed';
      note(batch, `${user.name} left the batch.`);
      break;
    }
    case 'message':
      check(batch.status !== 'closed', 409, 'This batch is closed.');
      rate(`chat:${user.id}`, 30, 60_000);
      note(batch, string(body.text, 1000, 'a message'), user);
      break;
    case 'quote': {
      check(owner && editable, 403, 'Only the host can edit checkout before ordering.');
      const upload = body.screenshot ? screenshotFrom(body.screenshot) : null;
      const previous = currentQuote(batch);
      const screenshot = upload?.id || previous?.screenshot;
      check(screenshot, 400, 'Add a cropped checkout screenshot.');
      const quote = makeQuote(batch, body, screenshot);
      check(upload || storeBill(previous) === storeBill(quote), 400, 'Upload a fresh checkout screenshot when the store bill changes.');
      if (upload) {
        check(db.screenshotBytes(batch.id) + upload.data.length <= 64 * 1024 * 1024, 409,
          'This batch has reached its receipt storage limit. Start a new batch to approve a different bill.');
        db.putScreenshot(upload.id, batch.id, upload.mime, upload.data);
      }
      batch.quotes.push(quote);
      batch.currentVersion = quote.version;
      batch.status = 'checkout';
      note(batch, quote.version === 1 ? 'The host pinned the final checkout. Review your share and approve it.' :
        'Checkout was updated. Everyone needs to approve the new total.');
      break;
    }
    case 'approve':
    case 'change': {
      const quote = currentQuote(batch);
      check(batch.status === 'checkout' && quote?.version === body.version, 409, 'Checkout has changed. Review the latest version.');
      if (action === 'approve') {
        check(!quote.changeRequests.length, 409, 'The host needs to address a requested change first.');
        if (!quote.approvals.includes(user.id)) {
          quote.approvals.push(user.id);
          if (allApproved(batch, quote)) note(batch, 'Everyone approved. The host can place the order.');
        }
      } else {
        const message = string(body.text, 400, 'what needs to change');
        check(!quote.changeRequests.some(entry => entry.userId === user.id), 409, 'Your change request is already with the host.');
        quote.changeRequests.push({ userId: user.id, name: user.name, text: message });
        quote.approvals = [];
        note(batch, `${user.name} requested a checkout change.`);
      }
      break;
    }
    case 'ordered': {
      const quote = currentQuote(batch);
      check(owner && batch.status === 'checkout' && quote?.version === body.version && allApproved(batch, quote), 409,
        'Everyone must approve the current checkout before ordering.');
      batch.pickup = string(body.pickup, 120, 'a campus pickup spot');
      batch.status = 'ordered';
      note(batch, `The host placed the order. Pickup will be at ${batch.pickup}.`);
      break;
    }
    case 'ready':
      check(owner && batch.status === 'ordered', 409, 'Only the host of a placed order can mark it ready.');
      batch.status = 'ready';
      note(batch, `Ready for pickup at ${batch.pickup}.`);
      break;
    case 'handoff': {
      check(owner && ['ready', 'complete'].includes(batch.status), 409, 'Mark the order ready before recording a handoff.');
      const member = batch.members.find(entry => entry.userId === body.userId && entry.userId !== batch.hostId);
      check(member, 404, 'This pickup member couldn’t be found.');
      if (member.handedOff && (member.paid || body.paid !== true)) return;
      member.handedOff = true;
      member.paid ||= body.paid === true;
      note(batch, `${member.name} picked up their items.`);
      if (batch.status === 'ready' && batch.members.every(entry => entry.userId === batch.hostId || entry.handedOff)) {
        batch.status = 'complete';
        note(batch, 'All pickups are complete.');
      }
      break;
    }
    case 'report': {
      check(['ordered', 'ready', 'complete'].includes(batch.status), 409, 'Report an issue after the order has been placed.');
      check(['Missed pickup', 'Missing or incorrect item', 'Payment issue', 'Other'].includes(body.kind), 400, 'Choose an issue type.');
      const text = string(body.text, 400, 'what happened');
      check(!batch.reports.some(report => report.userId === user.id && report.kind === body.kind), 409, 'You already reported this type of issue.');
      batch.reports.push({ userId: user.id, kind: body.kind, text, at: Date.now() });
      note(batch, `Pickup report · ${body.kind}\n${text}`, user);
      break;
    }
    default:
      throw new Problem(404, 'This action couldn’t be found.');
  }
}

const contentTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.webp': 'image/webp', '.ttf': 'font/ttf', '.svg': 'image/svg+xml' };

const fileCache = new Map();
function staticFile(res, pathname) {
  const file = pathname === '/' ? 'index.html' : /^\/(?:signin|campus)(?:\/[-a-z0-9]+)?\/?$/i.test(pathname) ? 'app.html' :
    /^\/(?:assets\/)?[a-z][a-z0-9.-]*\.(?:css|js|webp|png|ttf|svg)$/.test(pathname) ? pathname.slice(1) : '';
  check(file, 404, 'This page couldn’t be found.');
  let data = fileCache.get(file);
  if (!data) {
    try { data = readFileSync(join(root, 'public', file)); }
    catch { throw new Problem(404, 'This file couldn’t be found.'); }
    if (production) fileCache.set(file, data);
  }
  // Fonts and images never change in place; pages, styles and scripts revalidate so deploys take effect.
  const cache = production && file.startsWith('assets/') ? 'public, max-age=86400' : 'no-cache';
  res.writeHead(200, { 'Content-Type': contentTypes[extname(file)], 'Content-Length': data.length, 'Cache-Control': cache });
  res.end(data);
}

async function route(req, res) {
  if (req.url === '/healthz' && ['GET', 'HEAD'].includes(req.method)) {
    check(db.ping() && !shuttingDown, 503, 'Unavailable');
    return json(res, 200, { ok: true });
  }
  const requestOrigin = URL.parse(`http://${req.headers.host || 'invalid'}`);
  const local = localOnly && requestOrigin && req.headers.host === requestOrigin.host &&
    isLoopback(requestOrigin.hostname) && requestOrigin.port === String(port);
  check(local || (!demo && req.headers.host === new URL(origin).host), 403, 'This hostname isn’t configured.');
  const url = new URL(req.url, origin);
  const path = url.pathname;
  const method = req.method;
  if (!path.startsWith('/api/')) {
    check(method === 'GET', 405, 'This method isn’t supported.');
    return staticFile(res, path);
  }
  const batchPath = path.match(/^\/api\/batches\/([a-f0-9-]{36})(?:\/(?:([a-z]+)(?:\/([a-f0-9-]{36}))?))?$/);
  if (method === 'POST') {
    check(req.headers.origin === origin || local && req.headers.origin === requestOrigin.origin, 403, 'Open CartBatch in its own browser tab.');
    if (path === '/api/auth/code') return sendCode(req, res, await readJson(req, 4096));
    if (path === '/api/auth/verify') return verifyCode(req, res, await readJson(req, 4096));
    if (path === '/api/auth/logout') {
      const id = sessionId(req);
      if (id && signedIn(req)) requireAccount(req);
      if (id) db.deleteSession(id);
      res.setHeader('Set-Cookie', sessionCookie('', 0));
      return json(res, 200, { ok: true });
    }
    const quoting = batchPath?.[2] === 'quote' && !batchPath[3];
    {
      const user = requireAccount(req);
      if (quoting) {
        const batch = findBatch(batchPath[1], user);
        check(isMember(batch, user), 404, 'This batch couldn’t be found.');
        check(batch.hostId === user.id && ['open', 'checkout'].includes(batch.status), 403, 'Only the host can edit checkout before ordering.');
        rate(`quote:${user.id}`, 12, 600_000);
      }
    }
    const body = await readJson(req, quoting ? 5_650_000 : 12_000);
    const result = db.transaction(() => {
      const user = requireAccount(req);
      if (path === '/api/batches') {
        rate(`create:${user.id}`, 8, 60_000);
        const batch = newBatch(user, body, minutes);
        db.saveBatch(batch);
        return view(batch, user, maxSize);
      }
      check(batchPath?.[2] && !batchPath[3], 404, 'This action couldn’t be found.');
      const batch = findBatch(batchPath[1], user);
      mutateBatch(batch, user, batchPath[2], body);
      db.saveBatch(batch);
      return isMember(batch, user) ? view(batch, user, maxSize) : { ok: true };
    });
    return json(res, 200, result);
  }
  check(method === 'GET', 405, 'This method isn’t supported.');
  if (path === '/api/config') {
    const user = signedIn(req);
    return json(res, 200, {
    user: user ? publicUser(user) : null, demo, people: demo ? demoPeople : [], minutes, maxSize, feeNames,
    campusDomain: campuses.size === 1 ? [...campuses.keys()][0] : null,
    });
  }
  const user = requireAccount(req);
  if (path === '/api/feed') {
    const scoped = db.feed(user.domain, user.id, Date.now(), 300);
    const ordered = scoped.map(batch => summary(batch, user, maxSize)).sort((a, b) => b.updatedAt - a.updatedAt);
    return json(res, 200, { open: ordered.filter(batch => batch.joinable), mine: ordered.filter(batch => batch.mine) });
  }
  check(batchPath, 404, 'This page couldn’t be found.');
  const batch = findBatch(batchPath[1], user);
  check(isMember(batch, user), 404, 'This batch couldn’t be found.');
  if (!batchPath[2]) return json(res, 200, view(batch, user, maxSize));
  check(batchPath[2] === 'screenshot' && batchPath[3], 404, 'This file couldn’t be found.');
  check(batch.quotes.some(quote => quote.screenshot === batchPath[3] && quote.shares.some(share => share.userId === user.id)),
    404, 'This screenshot couldn’t be found.');
  const screenshot = db.getScreenshot(batchPath[3], batch.id);
  check(screenshot, 404, 'This screenshot couldn’t be found.');
  res.writeHead(200, { 'Content-Type': screenshot.mime, 'Cache-Control': 'private, no-store' });
  res.end(screenshot.data);
}

let shuttingDown = false;
const server = createServer({ headersTimeout: 15_000, requestTimeout: 60_000, keepAliveTimeout: 5_000 }, (req, res) => {
  const started = performance.now();
  if (accessLog && req.url !== '/healthz') res.on('finish', () => console.log(JSON.stringify({
    at: new Date().toISOString(), method: req.method, path: req.url.split('?')[0], status: res.statusCode,
    ms: Math.round(performance.now() - started),
  })));
  if (publicUrl.protocol === 'https:') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  if (shuttingDown) res.setHeader('Connection', 'close');
  route(req, res).catch(error => {
    const status = error instanceof Problem ? error.status : 500;
    if (!req.complete && !res.headersSent) res.setHeader('Connection', 'close');
    if (status === 500) console.error(error);
    if (!res.headersSent) json(res, status, { error: status === 500 ? 'Something went wrong. Try again.' : error.message,
      code: error instanceof Problem ? error.code : undefined });
    else res.end();
  });
});

function housekeeping() {
  try {
    const now = Date.now();
    const removed = db.purge(now, retentionDays ? now - retentionDays * 86_400_000 : 0);
    if (removed.batches) console.log(`Removed ${removed.batches} batch(es) inactive for over ${retentionDays} days.`);
  } catch (error) {
    console.error('Housekeeping failed:', error);
  }
}
housekeeping();
const housekeepingTimer = setInterval(housekeeping, 3_600_000);
housekeepingTimer.unref();

server.listen(port, host, () => console.log(`CartBatch ${demo ? 'demo ' : ''}is ready at ${origin}`));

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}. Finishing open requests…`);
  clearInterval(housekeepingTimer);
  setTimeout(() => { console.error('Shutdown timed out; exiting.'); process.exit(1); }, 10_000).unref();
  server.close(() => { db.close(); process.exit(0); });
  server.closeIdleConnections();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shutdown(signal));
