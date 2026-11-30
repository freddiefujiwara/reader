// 新しい版の通知 (versionCheck) のコンポーネントテスト。
// versionCheck だけをモックし、実際の App をマウントして、
// 新版があるときだけ画面上部にバーが出ることと、管理画面の
// 更新パネルも同じ判定のときだけ出ることを固定する。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';
import { flushUntil } from './helpers/flush.js';

const FEEDS = [
  {
    id: 'b81e59da11f890d2',
    title: 'Rebuild',
    url: 'https://example.com/rebuild.xml',
    category: 'ポッドキャスト',
    lastStatus: '200',
    lastError: '',
    lastFetchedAt: '2026-11-15T01:00:00.000Z',
    unreadCount: 0,
  },
];

vi.mock('../src/lib/api.js', () => ({
  setStar: vi.fn(async () => ({ ok: true })),
  deleteFeed: vi.fn(async () => ({ ok: true })),
  exchangeSession: vi.fn(async () => ({ ok: true })),
  exchangeShare: vi.fn(async () => ({ ok: true })),
  listArticles: vi.fn(async () => ({ ok: true, feeds: FEEDS, articles: [] })),
  listFeeds: vi.fn(async () => ({ ok: true, feeds: FEEDS })),
  setStarSettings: vi.fn(async (token, settings) => ({ ok: true, star_settings: settings })),
  getShareLinkStatus: vi.fn(async () => ({ ok: true, active: false, expiresAt: null })),
  getFeedStats: vi.fn(async () => ({ ok: true, stats: {} })),
  issueShareLink: vi.fn(async () => ({ ok: true, token: 'dummy-share-token', expiresAt: '2026-12-16T05:47:00.000Z' })),
  revokeShareLink: vi.fn(async () => ({ ok: true })),
  logEvents: vi.fn(async () => ({ ok: true, saved: 0 })),
  reorderFeeds: vi.fn(async () => ({ ok: true })),
  saveFeed: vi.fn(async () => ({ ok: true, feed: FEEDS[0] })),
}));

vi.mock('../src/lib/feedFetch.js', () => ({
  fetchAllFeeds: vi.fn(async () => []),
  fetchFeedXml: vi.fn(async () => ''),
  fetchOneFeed: vi.fn(async (feed) => ({ feed, ok: false, entries: [], error: new Error('not mocked') })),
}));

vi.mock('../src/lib/versionCheck.js', () => ({
  detectNewVersion: vi.fn(async () => false),
  buildReloadUrl: vi.fn(() => '/reader/?v=1'),
}));

import App from '../src/App.vue';
import { detectNewVersion } from '../src/lib/versionCheck.js';

let app = null;
let el = null;
let errors = [];

const flush = async () => {
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};

function findButton(root, text) {
  return [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
}

async function mountApp() {
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.config.errorHandler = (err) => { errors.push(err); };
  app.mount(el);
  await flush();
}

beforeEach(() => {
  errors = [];
  document.body.innerHTML = '';
  localStorage.clear();
  localStorage.setItem(
    'reader:session:v1',
    JSON.stringify({ token: 'tok', role: 'owner', expiresAt: null })
  );
  window.HTMLElement.prototype.scrollIntoView = function () {};
  window.scrollTo = function () {};
  vi.clearAllMocks();
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  el = null;
});

describe('新しい版の通知バー', () => {
  it('新版が配信されていたらバーと「更新」ボタンが出る', async () => {
    detectNewVersion.mockResolvedValue(true);
    await mountApp();
    await flushUntil(() => el.querySelector('.update-bar'));
    const bar = el.querySelector('.update-bar');
    expect(bar, '通知バーが出る').toBeTruthy();
    expect(bar.textContent).toContain('新しい版があります');
    expect(findButton(bar, '更新'), 'バーに更新ボタンがある').toBeTruthy();
    expect(errors).toEqual([]);
  });

  it('同じ版ならバーは出ない', async () => {
    detectNewVersion.mockResolvedValue(false);
    await mountApp();
    await flush();
    expect(el.querySelector('.update-bar')).toBeNull();
    expect(errors).toEqual([]);
  });
});

describe('管理画面の手動更新ボタン', () => {
  it('新版があるとき、管理画面の先頭に「アプリを最新版に更新」がある', async () => {
    detectNewVersion.mockResolvedValue(true);
    await mountApp();
    await flushUntil(() => el.querySelector('.update-bar'));
    findButton(el, '管理').click();
    await flush();
    const btn = findButton(el, 'アプリを最新版に更新');
    expect(btn, '手動の更新ボタンがある').toBeTruthy();
    const panel = btn.closest('.app-update-panel');
    expect(panel, '更新パネルの中にある').toBeTruthy();
    // フィード追加ボタンや一覧より前に出る (先頭に置いた意味の担保)。
    const head = el.querySelector('.feed-admin-head');
    expect(head, 'フィード管理の先頭要素がある').toBeTruthy();
    expect(
      panel.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING,
      '更新パネルがフィード管理より前にある'
    ).toBeTruthy();
    expect(errors).toEqual([]);
  });

  it('最新版なら管理画面に更新パネルは出ない', async () => {
    detectNewVersion.mockResolvedValue(false);
    await mountApp();
    findButton(el, '管理').click();
    await flush();
    expect(findButton(el, 'アプリを最新版に更新'), '更新ボタンはない').toBeFalsy();
    expect(el.querySelector('.app-update-panel'), '更新パネルはない').toBeNull();
    expect(errors).toEqual([]);
  });
});
