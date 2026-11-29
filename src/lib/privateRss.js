// Private feeds use a dedicated API endpoint per environment and a
// Reader session of their own. The session (token + expiry only,
// never mail content) is kept in local storage like the regular
// session, so the feeds survive reloads and app restarts; it is
// dropped on sign-out or expiry.
import { postJson } from './api.js';
import { isStagingBuild } from '../staging-banner.js';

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

export async function listPrivateRss(sessionToken, apiUrl) {
  const { feeds } = await postJson({ action: 'private_rss_list', sessionToken }, options(apiUrl));
  return Array.isArray(feeds) ? feeds : [];
}

export async function openPrivateRss(idToken, apiUrl) {
  const { role, sessionToken, expiresAt } = await postJson({ action: 'exchange_session', idToken }, options(apiUrl));
  const expires = Date.parse(expiresAt);
  if (role !== 'owner' || typeof sessionToken !== 'string' || !Number.isFinite(expires) || expires <= Date.now()) {
    throw new Error('private_rss_auth');
  }
  const feeds = await listPrivateRss(sessionToken, apiUrl);
  return { token: sessionToken, expires, feeds };
}

export function privateSessionKey(env) {
  return isStagingBuild(env) ? 'reader:private-session:v1:staging' : 'reader:private-session:v1';
}

export function savePrivateSession(session, storage = localStorage, env) {
  if (!session || !session.token) return;
  try {
    storage.setItem(privateSessionKey(env), JSON.stringify({
      token: session.token,
      expires: session.expires || null,
    }));
  } catch {
    // 保存できなくても、その場のセッション自体は使える。
  }
}

export function loadPrivateSession(storage = localStorage, env, now = Date.now()) {
  try {
    const raw = storage.getItem(privateSessionKey(env));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.token) return null;
    if (parsed.expires && parsed.expires <= now) {
      storage.removeItem(privateSessionKey(env));
      return null;
    }
    return { token: parsed.token, expires: parsed.expires || null };
  } catch {
    return null;
  }
}

export function clearPrivateSession(storage = localStorage, env) {
  try {
    storage.removeItem(privateSessionKey(env));
  } catch {
    // 消せなくても致命的ではない。
  }
}

export async function readPrivateRss(sessionToken, feedId, apiUrl) {
  const { items } = await postJson({ action: 'private_rss_read', sessionToken, feedId }, options(apiUrl));
  return Array.isArray(items) ? items : [];
}
