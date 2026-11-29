// CartBatch storage on Supabase (Postgres through PostgREST, receipts in a private Storage bucket).
// Server-side only: it uses the project's secret key, which bypasses row-level security. See supabase/schema.sql.
import { randomUUID } from 'node:crypto';
import { Problem } from './domain.mjs';

const bucket = 'cartbatch-receipts';
const updatedAt = batch => batch.messages.at(-1)?.at ?? batch.createdAt;
const toUser = row => row && { id: row.id, email: row.email, name: row.name, domain: row.domain, supabaseId: row.supabase_id };

export function openSupabaseStore({ url, secretKey, request = fetch }) {
  const project = URL.parse(url ?? '');
  if (!project || project.protocol !== 'https:' || project.pathname !== '/' || !secretKey ||
      !/^(sb_secret_|eyJ)/.test(secretKey)) {
    throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY (the project secret key) for Supabase storage.');
  }
  // New-style secret keys go in the apikey header only; legacy service_role JWTs also need Authorization.
  const auth = { apikey: secretKey, ...(secretKey.startsWith('eyJ') ? { Authorization: `Bearer ${secretKey}` } : {}) };

  async function call(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
    let response;
    try {
      response = await request(new URL(path, project), {
        method,
        headers: { ...auth, ...(body !== undefined && !(body instanceof Uint8Array) ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body === undefined || body instanceof Uint8Array ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
    } catch (error) {
      throw Object.assign(new Problem(503, 'CartBatch’s database is unreachable. Try again in a moment.'), { cause: error });
    }
    if (raw) return response;
    const text = await response.text();
    if (!response.ok) {
      const error = new Error(`Supabase ${method} ${path.split('?')[0]} failed with ${response.status}: ${text.slice(0, 300)}`);
      error.status = response.status;
      throw error;
    }
    return text ? JSON.parse(text) : null;
  }
  const rest = (table, query = '', options) => call(`/rest/v1/${table}${query ? `?${query}` : ''}`, options);
  const rpc = (name, args) => call(`/rest/v1/rpc/${name}`, { method: 'POST', body: args });
  const eq = value => `eq.${encodeURIComponent(value)}`;
  const returning = { Prefer: 'return=representation' };

  function batchRow(batch) {
    return {
      id: batch.id, domain: batch.domain, status: batch.status, expires_at: batch.expiresAt,
      updated_at: updatedAt(batch), member_ids: batch.members.map(member => member.userId), data: batch,
    };
  }

  return {
    async ping() {
      await rest('cartbatch_meta', 'select=key&limit=1');
      return true;
    },
    async flag(key) {
      return (await rest('cartbatch_meta', `select=value&key=${eq(key)}`))[0]?.value === '1';
    },
    async setFlag(key) {
      await rest('cartbatch_meta', 'on_conflict=key', {
        method: 'POST', body: { key, value: '1' }, headers: { Prefer: 'resolution=merge-duplicates' },
      });
    },

    async user(id) {
      return toUser((await rest('cartbatch_users', `select=*&id=${eq(id)}`))[0]);
    },
    async addUser(email, name) {
      const created = await rest('cartbatch_users', 'on_conflict=email', {
        method: 'POST', body: { id: randomUUID(), email, name, domain: email.split('@')[1] },
        headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      });
      return toUser(created[0] ?? (await rest('cartbatch_users', `select=*&email=${eq(email)}`))[0]);
    },
    async updateUserName(id, name) {
      await rest('cartbatch_users', `id=${eq(id)}`, { method: 'PATCH', body: { name } });
    },
    async supabaseOwner(supabaseId) {
      return (await rest('cartbatch_users', `select=id&supabase_id=${eq(supabaseId)}`))[0]?.id ?? null;
    },
    async linkSupabase(userId, supabaseId) {
      await rest('cartbatch_users', `id=${eq(userId)}&supabase_id=is.null`, { method: 'PATCH', body: { supabase_id: supabaseId } });
    },

    async sessionUser(id, now) {
      const rows = await rest('cartbatch_sessions', `select=user:cartbatch_users(*)&id=${eq(id)}&until=gt.${now}`);
      return toUser(rows[0]?.user) ?? null;
    },
    async createSession(id, userId, until) {
      await rest('cartbatch_sessions', '', { method: 'POST', body: { id, user_id: userId, until } });
    },
    async deleteSession(id) {
      await rest('cartbatch_sessions', `id=${eq(id)}`, { method: 'DELETE' });
    },

    async batch(id) {
      return (await rest('cartbatch_batches', `select=data&id=${eq(id)}`))[0]?.data ?? null;
    },
    async createBatch(batch) {
      await rest('cartbatch_batches', '', { method: 'POST', body: batchRow(batch) });
    },
    // Optimistic concurrency: save only if nobody else changed the batch since we read it, otherwise rerun `work`.
    async updateBatch(id, work) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const row = (await rest('cartbatch_batches', `select=rev,data&id=${eq(id)}`))[0];
        const batch = row?.data ?? null;
        const result = work(batch);
        const saved = await rest('cartbatch_batches', `id=${eq(id)}&rev=eq.${row.rev}`, {
          method: 'PATCH', body: { ...batchRow(batch), rev: row.rev + 1 }, headers: returning,
        });
        if (saved.length) return result;
        await new Promise(resolve => setTimeout(resolve, 20 + Math.random() * 80 * (attempt + 1)));
      }
      throw new Problem(409, 'Lots of people are editing this batch right now. Try again.');
    },
    async feed(domain, userId, now, limit) {
      const rows = await rest('cartbatch_batches', [
        'select=data', `domain=${eq(domain)}`,
        `or=(and(status.eq.open,expires_at.gt.${now}),member_ids.cs.%7B${encodeURIComponent(userId)}%7D)`,
        'order=updated_at.desc', `limit=${limit}`,
      ].join('&'));
      return rows.map(row => row.data);
    },

    async putScreenshot(id, batchId, mime, data) {
      await call(`/storage/v1/object/${bucket}/${batchId}/${id}`, {
        method: 'POST', body: new Uint8Array(data), headers: { 'Content-Type': mime, 'x-upsert': 'false' },
      });
    },
    async getScreenshot(id, batchId) {
      const response = await call(`/storage/v1/object/authenticated/${bucket}/${batchId}/${id}`, { raw: true });
      if (response.status === 400 || response.status === 404) return null;
      if (!response.ok) throw new Error(`Supabase Storage returned ${response.status} for a receipt.`);
      return { mime: response.headers.get('content-type'), data: Buffer.from(await response.arrayBuffer()) };
    },

    async addUniversityRequest({ id, university, email }) {
      await rest('cartbatch_university_requests', '', { method: 'POST', body: { id, university, email } });
    },

    async hit(key, limit, window) {
      return (await rpc('cartbatch_hit', { p_key: key, p_limit: limit, p_window_ms: window })) === true;
    },

    async purge(now, before) {
      const rows = await rpc('cartbatch_purge', { p_now_ms: now, p_before_ms: before || 0 });
      const ids = rows.map(row => row.batch_id).filter(Boolean);
      for (const batchId of ids) {
        const files = await call(`/storage/v1/object/list/${bucket}`, { method: 'POST', body: { prefix: batchId, limit: 1000 } });
        if (files?.length) {
          await call(`/storage/v1/object/${bucket}`, { method: 'DELETE', body: { prefixes: files.map(file => `${batchId}/${file.name}`) } });
        }
      }
      return { sessions: Number(rows[0]?.sessions ?? 0), batches: ids.length };
    },
  };
}
