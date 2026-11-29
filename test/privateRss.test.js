import { afterEach, expect, it, vi } from 'vitest';
import {
  clearPrivateSession, loadPrivateSession, openPrivateRss, privateRssEndpoint,
  readPrivateRss, savePrivateSession,
} from '../src/lib/privateRss.js';
const api = 'https://script.google.com/macros/s/STAGE_FIXTURE/exec';
const env = { VITE_STAGING: '1', VITE_PRIVATE_RSS_STAGING_API: api };
afterEach(vi.unstubAllGlobals);
it('never points the staging-only UI at the regular Reader API', () => {
  expect(privateRssEndpoint(env, 'https://regular.test')).toBe(api);
  expect(privateRssEndpoint(env, api)).toBe('');
  expect(privateRssEndpoint({ ...env, VITE_STAGING: '0' }, '')).toBe('');
  expect(privateRssEndpoint({ ...env, VITE_PRIVATE_RSS_STAGING_API: api + '?token=x' }, '')).toBe('');
});
it('uses the production endpoint outside staging and keeps the two environments separate', () => {
  const prodApi = 'https://script.google.com/macros/s/PROD_FIXTURE/exec';
  const prodEnv = { VITE_PRIVATE_RSS_API: prodApi };
  expect(privateRssEndpoint(prodEnv, 'https://regular.test')).toBe(prodApi);
  expect(privateRssEndpoint(prodEnv, prodApi)).toBe('');
  expect(privateRssEndpoint({ ...prodEnv, VITE_PRIVATE_RSS_API: prodApi + '?token=x' }, '')).toBe('');
  expect(privateRssEndpoint({ VITE_PRIVATE_RSS_API: prodApi, VITE_PRIVATE_RSS_STAGING_API: api }, '')).toBe(prodApi);
  expect(privateRssEndpoint({ ...env, VITE_PRIVATE_RSS_API: prodApi }, '')).toBe(api);
});
it('uses one dedicated owner session and never forwards a feed credential to the browser', async () => {
  const sessionToken = 'fixture';
  const replies = [
    { ok: true, role: 'owner', sessionToken, expiresAt: '2099-01-01T00:00:00Z' },
    { ok: true, feeds: [{ id: 'a', title: '例' }] },
    { ok: true, items: [{ id: 'example-1', title: '架空' }] },
  ];
  const fetcher = vi.fn(async () => ({ ok: true, json: async () => replies.shift() }));
  vi.stubGlobal('fetch', fetcher);
  const result = await openPrivateRss('id-fixture', api);
  expect(result.feeds).toEqual([{ id: 'a', title: '例' }]);
  expect(await readPrivateRss(result.token, 'a', api)).toEqual([{ id: 'example-1', title: '架空' }]);
  expect(fetcher.mock.calls.map(([url, opts]) => [url, opts.cache, JSON.parse(opts.body).action])).toEqual([
    [api, 'no-store', 'exchange_session'], [api, 'no-store', 'private_rss_list'], [api, 'no-store', 'private_rss_read'],
  ]);
});
it('stops before requesting feeds for a shared session', async () => {
  const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, role: 'readonly' }) }));
  vi.stubGlobal('fetch', fetcher);
  await expect(openPrivateRss('fixture', api)).rejects.toThrow('private_rss_auth');
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('persists only the private token and expiry, separated per environment', () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  savePrivateSession({ token: 'tok-fixture', expires: 4102444800000 }, storage, {});
  expect(loadPrivateSession(storage, {})).toEqual({ token: 'tok-fixture', expires: 4102444800000 });
  expect(store.get('reader:private-session:v1')).not.toContain('mail');
  // ステージングは別キーで、混ざらない。
  expect(loadPrivateSession(storage, { VITE_STAGING: '1' })).toBeNull();
  savePrivateSession({ token: 'tok-stage', expires: 4102444800000 }, storage, { VITE_STAGING: '1' });
  expect(loadPrivateSession(storage, { VITE_STAGING: '1' }).token).toBe('tok-stage');
  expect(loadPrivateSession(storage, {}).token).toBe('tok-fixture');
  // 期限切れは読み出し時に捨てる。
  savePrivateSession({ token: 'tok-old', expires: 1000 }, storage, {});
  expect(loadPrivateSession(storage, {}, 2000)).toBeNull();
  clearPrivateSession(storage, { VITE_STAGING: '1' });
  expect(loadPrivateSession(storage, { VITE_STAGING: '1' })).toBeNull();
});
