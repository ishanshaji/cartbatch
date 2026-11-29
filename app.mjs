// Platform-independent CartBatch API. It takes a web Request and returns a web Response, so the same code runs
// in the local Node server (server.mjs) and in a Netlify Function (netlify/functions/api.mjs).
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { createSupabaseAuth } from './supabase-auth.mjs';
import {
  allApproved, check, currentQuote, demoCampuses, demoPeople, feeNames, isMember, isOpen,
  makeQuote, memberFrom, newBatch, note, Problem, string, summary, view,
} from './domain.mjs';

export const maxScreenshotBytes = 3 * 1024 * 1024;
const maxReceiptBytesPerBatch = 64 * 1024 * 1024;
const isLoopback = name => ['localhost', '127.0.0.1', '[::1]'].includes(name);

function parseCampuses(text) {
  let value;
  try { value = JSON.parse(text || '{}'); } catch { value = null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Set CARTBATCH_CAMPUSES to a JSON object such as {"students.example.edu":"Example University"}.');
  }
  return value;
}

// Reads and validates settings. `listen` describes the local listener; serverless platforms pass null.
export function loadConfig(env, { demo = false, listen = null } = {}) {
  const port = Number(env.PORT || 4173);
  const publicUrl = new URL(env.CARTBATCH_ORIGIN || `http://localhost:${port}`);
  if (publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash || publicUrl.pathname !== '/' ||
      !['http:', 'https:'].includes(publicUrl.protocol)) throw new Error('Use a plain HTTP or HTTPS origin for CARTBATCH_ORIGIN.');
  const campusEntries = demo ? demoCampuses : parseCampuses(env.CARTBATCH_CAMPUSES);
  const campuses = new Map(Object.entries(campusEntries).map(([domain, name]) => [domain.trim().toLowerCase(), String(name).trim()]));
  // Several email domains can belong to one university (staff and student mail, for example). They share one feed,
  // keyed by the first domain listed for that university.
  const campusList = [];
  const canonical = new Map();
  for (const [domain, name] of campuses) {
    let campus = campusList.find(entry => entry.name === name);
    if (!campus) {
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'campus';
      campusList.push(campus = { id: campusList.some(entry => entry.id === slug) ? `${slug}-${campusList.length + 1}` : slug, name, domain });
    }
    canonical.set(domain, campus.domain);
  }
  const supabaseAuth = !demo && (env.SUPABASE_URL || env.SUPABASE_PUBLISHABLE_KEY)
    ? createSupabaseAuth({ url: env.SUPABASE_URL, publishableKey: env.SUPABASE_PUBLISHABLE_KEY })
    : null;
  const resend = !demo && !supabaseAuth && env.RESEND_API_KEY && env.CARTBATCH_EMAIL_FROM
    ? { key: env.RESEND_API_KEY, from: env.CARTBATCH_EMAIL_FROM } : null;
  const retentionDays = Number(env.CARTBATCH_RETENTION_DAYS ?? 90);
  if (!Number.isFinite(retentionDays) || retentionDays < 0) throw new Error('Set CARTBATCH_RETENTION_DAYS to 0 (keep forever) or a number of days.');
  const production = env.NODE_ENV === 'production' || !listen;
  const localOnly = !!listen && ['127.0.0.1', '::1'].includes(listen.host) && isLoopback(publicUrl.hostname);
  if (production || !localOnly) {
    if (demo || publicUrl.protocol !== 'https:' || isLoopback(publicUrl.hostname)) {
      throw new Error('Public CartBatch requires a public HTTPS origin and real email sign-in. Run the demo on loopback.');
    }
    if (!campuses.size || !(supabaseAuth || resend)) {
      throw new Error('Configure the allowed campuses and an email provider before starting a public server.');
    }
  }
  if (demo && !localOnly) throw new Error('Demo is available on loopback only.');
  return {
    demo, port, publicUrl, origin: publicUrl.origin, campuses, campusList, canonical, supabaseAuth, resend, production, localOnly,
    retentionDays,
    minutes: Math.max(1, Math.min(60, Math.trunc(Number(env.CARTBATCH_BATCH_MINUTES) || 15))),
    maxSize: Math.max(2, Math.min(4, Math.trunc(Number(env.CARTBATCH_BATCH_SIZE) || 4))),
  };
}

export function securityHeaders(config) {
  return {
    ...(config.publicUrl.protocol === 'https:' ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  };
}

export async function seedDemo(store, minutes) {
  if (await store.flag('seeded')) return;
  const people = [];
  for (const person of demoPeople) people.push(await store.addUser(person.email, person.name));
  const [k, m, d, i] = people;
  for (const [user, name, shop, estimate, willing, notes] of [
    [m, 'Strawberry milkshake', 'Instamart', 4000, true, 'Picking up by the library. Happy to host.'],
    [d, 'Salted potato chips', 'Blinkit', 4500, false, 'Anyone else ordering before evening class?'],
    [k, 'Cold coffee', 'Instamart', 6500, false, 'One bottle for the study room.'],
    [i, 'Chocolate biscuits', 'Blinkit', 3500, true, 'Pickup near the main gate.'],
  ]) {
    const link = shop === 'Blinkit' ? 'https://blinkit.com/' : 'https://instamart.in/';
    await store.createBatch(newBatch(user, { name, store: shop, estimate, willing, notes, link, quantity: 1 }, minutes));
  }
  await store.setFlag('seeded');
}

export function createApp(config, store) {
  const { demo, origin, publicUrl, campuses, campusList, canonical, supabaseAuth, resend, minutes, maxSize, localOnly, port } = config;
  const secret = randomBytes(32);
  const challenges = new Map(); // Demo and Resend codes only; a single long-lived process is required for these modes.
  const digest = value => createHash('sha256').update(value).digest('hex');
  const codeHash = (email, code) => createHmac('sha256', secret).update(`${email}\n${code}`).digest();
  const regularDomain = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i;
  const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9.-]+)$/i;
  const sessionAge = 7 * 24 * 60 * 60;
  const cookieName = publicUrl.protocol === 'https:' ? '__Host-cartbatchSession' : 'cartbatchSession';
  const cookiePattern = new RegExp(`(?:^|; *)${cookieName}=([a-f0-9]{64})(?:;|$)`);
  // The signed-in user as the app sees them: on their university's shared feed, or null if it isn't supported.
  const onCampus = user => user && campuses.has(user.domain) ? { ...user, domain: canonical.get(user.domain) } : null;
  const publicUser = user => ({ id: user.id, name: user.name, email: user.email, domain: user.domain, campus: campuses.get(user.domain) });
  const headers = securityHeaders(config);

  async function rate(key, limit, window) {
    check(await store.hit(key, limit, window), 429, 'Too many attempts. Try again in a few minutes.');
  }

  function json(status, body, extra = {}) {
    return new Response(JSON.stringify(body), {
      status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
    });
  }

  function requestEmail(value) {
    const email = string(value, 254, 'your university email').toLowerCase();
    const match = email.match(emailPattern);
    if (!(match && regularDomain.test(match[1]) && campuses.has(match[1]))) {
      const error = new Problem(403, 'CartBatch isn’t available for this university email yet.');
      error.code = 'campus_unavailable';
      throw error;
    }
    return email;
  }

  async function sendCode(ip, body) {
    const email = requestEmail(body.email);
    await rate(`send:${ip}`, 30, 600_000);
    await rate(`send:${email}`, 5, 600_000);
    if (supabaseAuth) {
      await supabaseAuth.sendCode(email);
      return json(200, { sent: true });
    }
    const now = Date.now();
    for (const [key, challenge] of challenges) if (challenge.expires <= now) challenges.delete(key);
    check(demo || resend, 503, 'University email delivery hasn’t been configured yet.');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const pending = { hash: codeHash(email, code), tries: 0, expires: now + 600_000 };
    challenges.set(email, pending);
    if (!demo) {
      try {
        const result = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${resend.key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: resend.from, to: [email], subject: 'Your CartBatch sign-in code',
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
    return json(200, demo ? { sent: true, demoCode: code } : { sent: true });
  }

  function sessionCookie(value, age) {
    const secure = origin.startsWith('https:') ? '; Secure' : '';
    return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`;
  }

  function sessionId(request) {
    const value = request.headers.get('cookie')?.match(cookiePattern)?.[1];
    return value ? digest(value) : '';
  }

  async function signedIn(request) {
    const id = sessionId(request);
    return onCampus(id ? await store.sessionUser(id, Date.now()) : null);
  }

  async function requireAccount(request) {
    const user = await signedIn(request);
    check(user, 401, 'Sign in with your university email.');
    const expected = request.headers.get('x-cartbatch-account');
    if (expected && expected !== user.id) {
      const error = new Problem(409, 'Your signed-in account changed. Reload CartBatch.');
      error.code = 'account_changed';
      throw error;
    }
    return user;
  }

  async function verifyCode(request, ip, body) {
    const email = requestEmail(body.email);
    const name = string(body.name, 40, 'your name');
    const code = string(body.code, 10, 'the code from your email').replace(/\s/g, '');
    await rate(`verify:${ip}`, 80, 600_000);
    let supabaseId;
    if (supabaseAuth) {
      await rate(`verify:${email}`, 12, 600_000);
      check(/^\d{6,10}$/.test(code), 400, 'Enter the code from your email.');
      supabaseId = await supabaseAuth.verifyCode(email, code);
    } else {
      const challenge = challenges.get(email);
      check(challenge && challenge.expires > Date.now() && challenge.tries < 5, 400, 'This code expired. Request a new one.');
      challenge.tries++;
      check(/^\d{6}$/.test(code) && timingSafeEqual(challenge.hash, codeHash(email, code)), 400, 'That code doesn’t match.');
      challenges.delete(email);
    }
    const account = onCampus(await store.addUser(email, name));
    if (supabaseId) {
      const owner = await store.supabaseOwner(supabaseId);
      const conflicting = account.supabaseId && account.supabaseId !== supabaseId || owner && owner !== account.id;
      check(!conflicting, 403, 'This email can’t be linked to your CartBatch account.');
      if (!account.supabaseId) await store.linkSupabase(account.id, supabaseId);
    }
    const previous = sessionId(request);
    if (previous) await store.deleteSession(previous);
    const value = randomBytes(32).toString('hex');
    await store.createSession(digest(value), account.id, Date.now() + sessionAge * 1000);
    return json(200, { user: publicUser(account) }, { 'Set-Cookie': sessionCookie(value, sessionAge) });
  }

  async function readJson(request, limit) {
    check(request.headers.get('content-type')?.split(';')[0] === 'application/json', 415, 'Send data as JSON.');
    check(Number(request.headers.get('content-length') || 0) <= limit, 413, 'The upload is too large.');
    const chunks = [];
    let bytes = 0;
    if (request.body) for await (const chunk of request.body) {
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
    check(typeof value === 'string' && value.length <= Math.ceil(maxScreenshotBytes * 4 / 3) + 40, 400,
      'Upload a PNG, JPEG or WebP screenshot under 3 MB.');
    const match = value.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
    check(match, 400, 'Upload a PNG, JPEG or WebP screenshot.');
    const [, mime, encoded] = match;
    const data = Buffer.from(encoded, 'base64');
    const valid = mime === 'image/png' ? data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) :
      mime === 'image/jpeg' ? data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) :
        data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP';
    check(valid && data.length > 20 && data.length <= maxScreenshotBytes, 400, 'Upload a valid screenshot under 3 MB.');
    return { id: randomUUID(), mime, data };
  }

  function findBatch(batch, user) {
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

  // Applies one action to a batch in memory. It must stay free of I/O because the store may retry it.
  function mutateBatch(batch, user, action, body, upload) {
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
        note(batch, string(body.text, 1000, 'a message'), user);
        break;
      case 'quote': {
        check(owner && editable, 403, 'Only the host can edit checkout before ordering.');
        const previous = currentQuote(batch);
        const screenshot = upload?.id || previous?.screenshot;
        check(screenshot, 400, 'Add a cropped checkout screenshot.');
        const quote = makeQuote(batch, body, screenshot);
        check(upload || storeBill(previous) === storeBill(quote), 400, 'Upload a fresh checkout screenshot when the store bill changes.');
        if (upload) batch.receiptBytes = (batch.receiptBytes ?? 0) + upload.data.length;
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

  async function route(request, ip) {
    const url = new URL(request.url);
    const method = request.method;
    if (url.pathname === '/healthz' && ['GET', 'HEAD'].includes(method)) {
      check(await store.ping(), 503, 'Unavailable');
      return json(200, { ok: true });
    }
    const local = localOnly && isLoopback(url.hostname) && url.port === String(port);
    check(local || (!demo && url.host === publicUrl.host), 403, 'This hostname isn’t configured.');
    const path = url.pathname;
    check(path.startsWith('/api/'), 404, 'This page couldn’t be found.');
    const batchPath = path.match(/^\/api\/batches\/([a-f0-9-]{36})(?:\/(?:([a-z]+)(?:\/([a-f0-9-]{36}))?))?$/);
    if (method === 'POST') {
      const requestOrigin = request.headers.get('origin');
      check(requestOrigin === origin || local && requestOrigin === url.origin, 403, 'Open CartBatch in its own browser tab.');
      if (path === '/api/auth/code') return sendCode(ip, await readJson(request, 4096));
      if (path === '/api/auth/verify') return verifyCode(request, ip, await readJson(request, 4096));
      if (path === '/api/requests') {
        const body = await readJson(request, 4096);
        await rate(`request:${ip}`, 5, 3_600_000);
        const email = string(body.email, 254, 'your email', false).toLowerCase();
        check(!email || emailPattern.test(email), 400, 'Enter a valid email, or leave it blank.');
        await store.addUniversityRequest({
          id: randomUUID(), university: string(body.university, 120, 'your university’s name'), email: email || null,
          createdAt: Date.now(),
        });
        return json(200, { ok: true });
      }
      if (path === '/api/auth/logout') {
        const id = sessionId(request);
        if (id && await signedIn(request)) await requireAccount(request);
        if (id) await store.deleteSession(id);
        return json(200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
      }
      const user = await requireAccount(request);
      if (path === '/api/profile') {
        const body = await readJson(request, 4096);
        await rate(`profile:${user.id}`, 10, 600_000);
        const name = string(body.name, 40, 'your name');
        await store.updateUserName(user.id, name);
        return json(200, { user: publicUser({ ...user, name }) });
      }
      const action = batchPath?.[2];
      const quoting = action === 'quote' && !batchPath[3];
      if (quoting) {
        const batch = findBatch(await store.batch(batchPath[1]), user);
        check(isMember(batch, user), 404, 'This batch couldn’t be found.');
        check(batch.hostId === user.id && ['open', 'checkout'].includes(batch.status), 403, 'Only the host can edit checkout before ordering.');
        await rate(`quote:${user.id}`, 12, 600_000);
      }
      const body = await readJson(request, quoting ? Math.ceil(maxScreenshotBytes * 4 / 3) + 60_000 : 12_000);
      if (path === '/api/batches') {
        await rate(`create:${user.id}`, 8, 60_000);
        const batch = newBatch(user, body, minutes);
        await store.createBatch(batch);
        return json(200, view(batch, user, maxSize));
      }
      check(action && !batchPath[3], 404, 'This action couldn’t be found.');
      if (action === 'message') await rate(`chat:${user.id}`, 30, 60_000);
      let upload = null;
      if (quoting && body.screenshot) {
        upload = screenshotFrom(body.screenshot);
        const batch = await store.batch(batchPath[1]);
        check((batch.receiptBytes ?? 0) + upload.data.length <= maxReceiptBytesPerBatch, 409,
          'This batch has reached its receipt storage limit. Start a new batch to approve a different bill.');
        await store.putScreenshot(upload.id, batchPath[1], upload.mime, upload.data);
      }
      const result = await store.updateBatch(batchPath[1], batch => {
        findBatch(batch, user);
        mutateBatch(batch, user, action, body, upload);
        return isMember(batch, user) ? view(batch, user, maxSize) : { ok: true };
      });
      return json(200, result);
    }
    check(method === 'GET', 405, 'This method isn’t supported.');
    if (path === '/api/config') {
      const user = await signedIn(request);
      return json(200, {
        user: user ? publicUser(user) : null, demo, people: demo ? demoPeople : [], minutes, maxSize, feeNames,
        campuses: campusList.map(({ id, name }) => ({ id, name })),
      });
    }
    const user = await requireAccount(request);
    if (path === '/api/feed') {
      const scoped = await store.feed(user.domain, user.id, Date.now(), 300);
      const ordered = scoped.map(batch => summary(batch, user, maxSize)).sort((a, b) => b.updatedAt - a.updatedAt);
      return json(200, { open: ordered.filter(batch => batch.joinable), mine: ordered.filter(batch => batch.mine) });
    }
    check(batchPath, 404, 'This page couldn’t be found.');
    const batch = findBatch(await store.batch(batchPath[1]), user);
    check(isMember(batch, user), 404, 'This batch couldn’t be found.');
    if (!batchPath[2]) return json(200, view(batch, user, maxSize));
    check(batchPath[2] === 'screenshot' && batchPath[3], 404, 'This file couldn’t be found.');
    check(batch.quotes.some(quote => quote.screenshot === batchPath[3] && quote.shares.some(share => share.userId === user.id)),
      404, 'This screenshot couldn’t be found.');
    const screenshot = await store.getScreenshot(batchPath[3], batch.id);
    check(screenshot, 404, 'This screenshot couldn’t be found.');
    return new Response(screenshot.data, {
      status: 200, headers: { ...headers, 'Content-Type': screenshot.mime, 'Cache-Control': 'private, no-store' },
    });
  }

  return {
    headers,
    async handle(request, { ip = '' } = {}) {
      try {
        return await route(request, ip);
      } catch (error) {
        const status = error instanceof Problem ? error.status : 500;
        if (status === 500) console.error(error);
        return json(status, { error: status === 500 ? 'Something went wrong. Try again.' : error.message,
          code: error instanceof Problem ? error.code : undefined });
      }
    },
  };
}
