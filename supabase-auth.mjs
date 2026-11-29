import { check, Problem } from './domain.mjs';

export function createSupabaseAuth({ url, publishableKey, request = fetch }) {
  const project = URL.parse(url);
  if (!project || project.protocol !== 'https:' || project.username || project.password ||
      project.pathname !== '/' || project.search || project.hash ||
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey ?? '')) {
    throw new Error('Set SUPABASE_URL to the HTTPS Project URL and SUPABASE_PUBLISHABLE_KEY to the publishable key.');
  }

  async function post(endpoint, body) {
    try {
      const response = await request(new URL(`/auth/v1/${endpoint}`, project), {
        method: 'POST',
        headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        // Sending goes through the project's SMTP provider and can be slow, but the answer must arrive before the
        // hosting platform's own request limit so students see a real message.
        signal: AbortSignal.timeout(20_000),
        redirect: 'error',
      });
      const data = await response.json().catch(() => null);
      return { response, data };
    } catch {
      throw new Problem(502, 'Couldn’t reach the sign-in service. Try again in a moment.');
    }
  }

  return {
    async sendCode(email) {
      const { response, data } = await post('otp', { email, create_user: true });
      if (response.ok) return;
      check(response.status !== 429, 429, 'Sign-in email limit reached. Wait a little before requesting another code.');
      check(data?.error_code !== 'email_address_not_authorized', 503, 'Sign-in email delivery isn’t set up for this inbox yet.');
      throw new Problem(502, 'Couldn’t send your code. Try again in a moment.');
    },

    async verifyCode(email, code) {
      const { response, data } = await post('verify', { email, token: code, type: 'email' });
      check(response.status !== 429, 429, 'Too many attempts. Try again in a few minutes.');
      check(response.status !== 400 && response.status !== 403 && response.status !== 422, 400,
        'That code is incorrect or expired. Check the code or request a new one.');
      check(response.ok, 502, 'Couldn’t verify your code. Try again in a moment.');
      const user = data?.user;
      check(typeof user?.id === 'string' && user.id.length > 0 && typeof user?.email === 'string' &&
        user.email.toLowerCase() === email && user.email_confirmed_at, 502,
      'The sign-in service couldn’t confirm your email.');
      return user.id;
    },
  };
}
