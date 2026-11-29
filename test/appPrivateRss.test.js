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

function defaultPrivateImpl() {
  return async (body, opts) => {
    expect(opts.apiUrl).toBe(stage);
    if (body.action === 'exchange_session') return { ok: true, role: 'owner',
      sessionToken: 'synthetic-private-session', expiresAt: '2099-01-01T00:00:00Z' };
    if (body.action === 'private_rss_list') return { ok: true, feeds: [{ id: 'mock-rss', title: '架空のフィード' }] };
    if (body.action === 'private_rss_read') return { ok: true, items: [fixtureRow] };
    throw new Error('unexpected private request');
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
  postJson.mockImplementation(defaultPrivateImpl());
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
const articleCards = () => [...el.querySelectorAll('article.article-card')];
const cardsWithTitle = title => articleCards().filter(c => c.textContent.includes(title));
const categoryChip = name => [...el.querySelectorAll('.category-chips .chip')]
  .find(c => c.textContent.trim() === name);

// 本人ログインから、非公開メールが通常の記事カードとして
// タイムラインに出るまで進める (ログインすれば自動で出る)。
async function openOwnerTimeline() {
  installGoogle();
  mountApp();
  await flushUntil(() => credentialCallback);
  await credentialCallback({ credential: 'fixture-id-token' });
  await flushUntil(() => cardsWithTitle(fixtureRow.title).length === 1);
}

describe('非公開フィードの通常フィード化', () => {
  it('個人カテゴリの通常フィードとして表示され、更新しても重複せず、共有リンクに切り替えても残らない', async () => {
    await openOwnerTimeline();
    // カテゴリ「個人」とフィード名が通常のチップとして出ている。
    expect(categoryChip('個人')).not.toBeUndefined();
    expect(el.textContent).toContain('架空のフィード');
    expect(cardsWithTitle(fixtureRow.title)).toHaveLength(1);
    // 更新しても同じメールは1件のまま (ID で重複排除される)。
    button('更新').click();
    await flushUntil(() => button('更新'));
    await flushRound();
    expect(cardsWithTitle(fixtureRow.title)).toHaveLength(1);
    // メール内容は localStorage へ残さない。残るのは非公開
    // セッションのトークンと有効期限だけで、再表示に使う。
    expect(Object.values(localStorage).join(' ')).not.toMatch(/架空の非公開/);
    expect(localStorage.getItem('reader:private-session:v1:staging'))
      .toContain('synthetic-private-session');
    app.unmount();
    el.remove();
    postJson.mockClear();
    window.history.pushState(null, '', '/#share=fixture-shared-link');
    mountApp();
    await flushUntil(() => el.querySelector('.readonly-note'));
    expect(exchangeShare).toHaveBeenCalled();
    expect(el.querySelector('.readonly-note')).not.toBeNull();
    expect(el.textContent).not.toContain(fixtureRow.title);
    expect(el.textContent).not.toContain('架空のフィード');
    expect(postJson).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });

  it('保存済みのセッションからは再ログインなしで表示され、ページを離れても消えない', async () => {
    localStorage.setItem('reader:session:v1:staging', JSON.stringify({
      token: 'regular-owner', role: 'owner', expiresAt: null,
    }));
    localStorage.setItem('reader:private-session:v1:staging', JSON.stringify({
      token: 'synthetic-private-session', expires: Date.parse('2099-01-01T00:00:00Z'),
    }));
    installGoogle();
    mountApp();
    await flushUntil(() => cardsWithTitle(fixtureRow.title).length === 1);
    // カードは端末内の保存分から先に出ることがあるため、
    // 一覧の取り直しが記録されるまで待ってから確認する。
    await flushUntil(() => postJson.mock.calls.some(([b]) => b.action === 'private_rss_list'
      && b.sessionToken === 'synthetic-private-session'));
    expect(categoryChip('個人')).not.toBeUndefined();
    // 再ログインはしていない: どちらのセッション交換も呼ばれず、
    // 保存済みの非公開トークンで一覧を取り直している。
    expect(exchangeSession).not.toHaveBeenCalled();
    const privateCalls = postJson.mock.calls.map(([body]) => body);
    expect(privateCalls.some((b) => b.action === 'exchange_session')).toBe(false);
    expect(privateCalls.some((b) => b.action === 'private_rss_list'
      && b.sessionToken === 'synthetic-private-session')).toBe(true);
    // ページを離れても (pagehide) ローカル分は消えない。
    window.dispatchEvent(new Event('pagehide'));
    await flushRound();
    expect(cardsWithTitle(fixtureRow.title)).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('ログアウト後に届いたフィード結果は表示しない', async () => {
    await openOwnerTimeline();
    expect(cardsWithTitle(fixtureRow.title)).toHaveLength(1);
    // 次回の非公開読み取りだけを遅延させ、更新の途中でログアウトする。
    const fallback = defaultPrivateImpl();
    let resolveLate;
    postJson.mockImplementation(async (body, opts) => {
      if (body.action === 'private_rss_read') {
        return new Promise(resolve => { resolveLate = resolve; });
      }
      return fallback(body, opts);
    });
    button('更新').click();
    await flushUntil(() => resolveLate);
    expect(resolveLate).toBeTypeOf('function');
    button('ログアウト').click();
    resolveLate({ ok: true, items: [fixtureRow] });
    await flushUntil(() => el.querySelector('.signin-box'));
    await flushRound();
    expect(el.textContent).not.toContain(fixtureRow.title);
    // ログアウトで保存済みの非公開セッションも消える。
    expect(localStorage.getItem('reader:private-session:v1:staging')).toBeNull();
    expect(errors).toEqual([]);
  });
});
