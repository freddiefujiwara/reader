// Private feeds use a dedicated API endpoint per environment and an in-memory Reader session.
import { postJson } from './api.js';

export function privateRssEndpoint(env, regularApiUrl) {
  const endpoint = env?.VITE_STAGING === '1' ? env?.VITE_PRIVATE_RSS_STAGING_API : env?.VITE_PRIVATE_RSS_API;
  return typeof endpoint === 'string' &&
    /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint) &&
    endpoint !== regularApiUrl ? endpoint : '';
}

function options(apiUrl) {
  return { apiUrl, retries: 0, fetcher: (url, opts) => fetch(url, {
    ...opts, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
  }) };
}

export async function openPrivateRss(idToken, apiUrl) {
  const { role, sessionToken, expiresAt } = await postJson({ action: 'exchange_session', idToken }, options(apiUrl));
  const expires = Date.parse(expiresAt);
  if (role !== 'owner' || typeof sessionToken !== 'string' || !Number.isFinite(expires) || expires <= Date.now()) {
    throw new Error('private_rss_auth');
  }
  const { feeds } = await postJson({ action: 'private_rss_list', sessionToken }, options(apiUrl));
  return { token: sessionToken, expires, feeds: Array.isArray(feeds) ? feeds : [] };
}

export async function readPrivateRss(sessionToken, feedId, apiUrl) {
  const { items } = await postJson({ action: 'private_rss_read', sessionToken, feedId }, options(apiUrl));
  return Array.isArray(items) ? items : [];
}
