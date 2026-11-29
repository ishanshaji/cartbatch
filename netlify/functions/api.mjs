// The CartBatch API on Netlify. Pages and assets are served from public/ by Netlify's CDN.
import { configurationError, runtime } from '../runtime.mjs';

export default async (request, context) => {
  let app;
  try {
    ({ app } = runtime());
  } catch (error) {
    return configurationError(error);
  }
  return app.handle(request, { ip: context?.ip ?? '' });
};

export const config = { path: ['/api/*', '/healthz'] };
