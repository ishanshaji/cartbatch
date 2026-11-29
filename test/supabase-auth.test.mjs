import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSupabaseAuth } from '../supabase-auth.mjs';

const url = 'https://cartbatch-test.supabase.co';
const publishableKey = 'sb_publishable_test_key';
const email = 'student@manit.ac.in';
const code = '042001';

test('Supabase OTP uses the publishable key and confirms the submitted email', async () => {
  let calls = 0;
  const auth = createSupabaseAuth({
    url, publishableKey,
    async request(endpoint, options) {
      assert.equal(endpoint.origin, url);
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.apikey, publishableKey);
      assert.equal(options.redirect, 'error');
      if (++calls === 1) {
        assert.equal(endpoint.pathname, '/auth/v1/otp');
        assert.deepEqual(JSON.parse(options.body), { email, create_user: true });
        return Response.json({});
      }
      assert.equal(endpoint.pathname, '/auth/v1/verify');
      assert.deepEqual(JSON.parse(options.body), { email, token: code, type: 'email' });
      return Response.json({ user: { id: 'verified-id', email, email_confirmed_at: '2026-11-27T00:00:00Z' } });
    },
  });
  await auth.sendCode(email);
  assert.equal(await auth.verifyCode(email, code), 'verified-id');
  assert.equal(calls, 2);
});

test('Supabase sign-in refuses mismatched identities and reports email limits', async () => {
  const auth = createSupabaseAuth({
    url, publishableKey,
    async request(endpoint) {
      if (endpoint.pathname.endsWith('/otp')) return Response.json({ error_code: 'over_email_send_rate_limit' }, { status: 429 });
      return Response.json({
        user: { id: 'wrong-id', email: 'someone@else.example', email_confirmed_at: '2026-11-27T00:00:00Z' },
      });
    },
  });
  await assert.rejects(auth.sendCode(email), { status: 429 });
  await assert.rejects(auth.verifyCode(email, code), { status: 502 });
  assert.throws(() => createSupabaseAuth({ url, publishableKey: 'sb_secret_test_value' }), /publishable key/);
});
