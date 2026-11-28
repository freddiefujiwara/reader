import 'fake-indexeddb/auto';
import { flushRound, flushUntil } from './helpers/flush.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

vi.mock('../src/lib/api.js', () => ({
  postJson: vi.fn(),
  setStar: vi.fn(async () => ({ ok: true })),
  deleteFeed: vi.fn(async () => ({ ok: true })),
  exchangeSession: vi.fn(async () => ({ ok: true, sessionToken: 'tok', role: 'owner', expiresAt: null })),
  exchangeShare: vi.fn(async () => ({ ok: true, sessionToken: 'tok', role: 'readonly', expiresAt: null })),
  getShareLinkStatus: vi.fn(async () => ({ ok: true, active: false, expiresAt: null })),
  getFeedStats: vi.fn(async () => ({ ok: true, stats: {} })),
  issueShareLink: vi.fn(async () => ({ ok: true, token: 'dummy-share-token', expiresAt: '2026-12-16T05:47:00.000Z' })),
  listArticles: vi.fn(async () => ({ ok: true, feeds: [], articles: [] })),
  listFeeds: vi.fn(async () => ({ ok: true, feeds: [] })),
  reorderFeeds: vi.fn(async () => ({ ok: true })),
  revokeShareLink: vi.fn(async () => ({ ok: true })),
  logEvents: vi.fn(async () => ({ ok: true, saved: 0 })),
  saveFeed: vi.fn(async () => ({ ok: true, feed: null })),
}));

vi.mock('../src/lib/feedFetch.js', () => ({
  fetchAllFeeds: vi.fn(async () => []),
  fetchFeedXml: vi.fn(async () => ''),
  fetchOneFeed: vi.fn(async (feed) => ({ feed, ok: false, entries: [], error: new Error('not mocked') })),
}));

vi.mock('../src/config.js', () => ({
  API_URL: 'https://example.com/exec',
  GOOGLE_CLIENT_ID: 'test-client-id',
}));

import App from '../src/App.vue';
import { exchangeSession, exchangeShare, postJson } from '../src/lib/api.js';

const stage = 'https://script.google.com/macros/s/FIXTURE_READER_STAGE/exec';
const fixtureRow = { id: 'fixture-row', title: '架空の非公開メール', author: 'Fixture',
  date: '2026-11-28T12:00:00Z', summary: '架空の非公開本文' };
let app = null;
let el = null;
let errors = [];
let credentialCallback = null;



function mountApp() {
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.config.errorHandler = (err) => { errors.push(err); };
  app.mount(el);
}

function installGoogle() {
  credentialCallback = null;
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn((opts) => { credentialCallback = opts.callback; }),
        renderButton: vi.fn(),
        disableAutoSelect: vi.fn(),
      },
    },
  };
}

beforeEach(() => {
  errors = [];
  vi.stubEnv('VITE_STAGING', '1');
  vi.stubEnv('VITE_PRIVATE_RSS_STAGING_API', stage);
  document.body.innerHTML = '';
  window.scrollTo = () => {};
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  window.history.pushState(null, '', '/');
  localStorage.clear();
  delete window.google;
  vi.clearAllMocks();
  exchangeSession.mockResolvedValue({ ok: true, sessionToken: 'regular-owner', role: 'owner' });
  exchangeShare.mockResolvedValue({ ok: true, sessionToken: 'regular-shared', role: 'readonly' });
  postJson.mockImplementation(async (body, opts) => {
    expect(opts.apiUrl).toBe(stage);
    if (body.action === 'exchange_session') return { ok: true, role: 'owner',
      sessionToken: 'synthetic-private-session', expiresAt: '2099-01-01T00:00:00Z' };
    if (body.action === 'private_rss_list') return { ok: true, feeds: [{ id: 'mock-rss', title: '架空のフィード' }] };
    if (body.action === 'private_rss_read') return { ok: true, items: [fixtureRow] };
    throw new Error('unexpected private request');
  });
});

afterEach(async () => {
  for (let i = 0; i < 5; i += 1) await flushRound();
  if (app) app.unmount();
  app = null;
  el = null;
  delete window.google;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});


const button = name => [...el.querySelectorAll('button')].find(b => b.textContent.trim() === name);
const privatePanel = () => Array.from(el.querySelectorAll('section')).find(p => p.querySelector('h2')?.textContent === '非公開フィード');

async function openOwnerPreview() {
  installGoogle();
  mountApp();
  await flushUntil(() => credentialCallback && el.querySelector('input[type=checkbox]'));
  const optIn = el.querySelector('input[type=checkbox]');
  expect(optIn).not.toBeNull();
  optIn.click();
  await credentialCallback({ credential: 'fixture-id-token' });
  await flushUntil(() => privatePanel()?.textContent.includes('架空のフィード'));
  expect(privatePanel()?.textContent).toContain('架空のフィード');
}

describe('非公開フィードの画面境界', () => {
  it('本人の更新で同じ項目を一件表示し、共有リンクに切り替えても残さない', async () => {
    await openOwnerPreview();
    for (let i = 0; i < 2; i++) {
      [...privatePanel().querySelectorAll('button')].find(b => b.textContent.trim() === '更新').click();
      await flushRound();
      await flushUntil(() => privatePanel()?.textContent.includes(fixtureRow.title));
      expect(privatePanel().querySelectorAll('li')).toHaveLength(1);
      expect(postJson.mock.calls.filter(([body]) => body.action === 'private_rss_read')).toHaveLength(i + 1);
    }
    expect(Object.values(localStorage).join(' ')).not.toMatch(/synthetic-private-session|架空の非公開/);
    app.unmount();
    el.remove();
    postJson.mockClear();
    window.history.pushState(null, '', '/#share=fixture-shared-link');
    mountApp();
    await flushUntil(() => el.querySelector('.readonly-note'));
    expect(exchangeShare).toHaveBeenCalled();
    expect(el.querySelector('.readonly-note')).not.toBeNull();
    expect(privatePanel()).toBeUndefined();
    expect(el.textContent).not.toContain(fixtureRow.title);
    expect(postJson).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });

  it('ログアウト後に届いたフィード結果は表示しない', async () => {
    await openOwnerPreview();
    let resolveLate;
    postJson.mockImplementationOnce(() => new Promise(resolve => { resolveLate = resolve; }));
    [...privatePanel().querySelectorAll('button')].find(b => b.textContent.trim() === '更新').click();
    await flushUntil(() => resolveLate);
    expect(resolveLate).toBeTypeOf('function');
    button('ログアウト').click();
    resolveLate({ ok: true, items: [fixtureRow] });
    await flushUntil(() => el.querySelector('.signin-box'));
    expect(privatePanel()).toBeUndefined();
    expect(el.textContent).not.toContain(fixtureRow.title);
    expect(errors).toEqual([]);
  });
});
