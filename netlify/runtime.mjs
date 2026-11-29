// Shared setup for CartBatch's Netlify Functions. Created once per function instance and reused across requests.
import { createApp, loadConfig } from '../app.mjs';
import { openSupabaseStore } from '../store-supabase.mjs';

let instance;

export function runtime(env = process.env) {
  if (instance) return instance;
  const origin = env.CARTBATCH_ORIGIN || env.URL;
  const config = loadConfig({ ...env, CARTBATCH_ORIGIN: origin, NODE_ENV: 'production' });
  // Sign-in codes for the Resend fallback live in process memory, which serverless instances don't share.
  if (!config.supabaseAuth) throw new Error('Netlify deployments need SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY for sign-in.');
  const store = openSupabaseStore({ url: env.SUPABASE_URL, secretKey: env.SUPABASE_SECRET_KEY });
  instance = { config, store, app: createApp(config, store) };
  return instance;
}

export function configurationError(error) {
  console.error('CartBatch configuration error:', error.message);
  return Response.json({ error: 'CartBatch isn’t fully set up yet. The site owner needs to finish configuration.' }, {
    status: 503, headers: { 'Cache-Control': 'no-store' },
  });
}
