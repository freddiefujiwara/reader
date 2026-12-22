// 管理画面のタブ分割 (フィード / 全体設定 / 共有リンク) の
// コンポーネントテスト。API だけをモックし、実際の App をマウント
// してタブの切り替えで表示が入れ替わることを固定する。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';

const FEEDS = [
  {
    id: 'b81e59da11f890d2',
    title: 'Rebuild',
    url: 'https://example.com/rebuild.xml',
    category: 'ポッドキャスト',
    lastStatus: '200',
    lastError: '',
    lastFetchedAt: '2026-11-15T01:00:00.000Z',
    unreadCount: 3,
  },
  {
    id: '35797c975382389f',
    title: 'X freddie',
    url: 'https://example.com/x.xml',
    category: 'private',
    lastStatus: '200',
    lastError: '',
    lastFetchedAt: '2026-11-15T01:00:00.000Z',
    unreadCount: 46,
  },
];

vi.mock('../src/lib/api.js', () => ({
  setStar: vi.fn(async () => ({ ok: true })),
  deleteFeed: vi.fn(async () => ({ ok: true })),
  exchangeSession: vi.fn(async () => ({ ok: true })),
  exchangeShare: vi.fn(async () => ({ ok: true })),
  listArticles: vi.fn(async () => ({ ok: true, feeds: FEEDS, articles: [], star_settings: { mode: 'recent', count: 3, minSec: 90 } })),
  listFeeds: vi.fn(async () => ({ ok: true, feeds: FEEDS, star_settings: { mode: 'recent', count: 3, minSec: 90 } })),
  setStarSettings: vi.fn(async (token, settings) => ({ ok: true, star_settings: settings })),
  getShareLinkStatus: vi.fn(async () => ({ ok: true, active: false, expiresAt: null })),
  getFeedStats: vi.fn(async () => ({ ok: true, stats: {} })),
  getFetchProxyToken: vi.fn(async () => ({ ok: true, token: '' })),
  issueShareLink: vi.fn(async () => ({ ok: true, token: 'dummy-share-token', expiresAt: '2026-12-16T05:47:00.000Z' })),
  revokeShareLink: vi.fn(async () => ({ ok: true })),
  logEvents: vi.fn(async () => ({ ok: true, saved: 0 })),
  reorderFeeds: vi.fn(async () => ({ ok: true })),
  saveFeed: vi.fn(async () => ({ ok: true, feed: FEEDS[0] })),
}));

vi.mock('../src/lib/feedFetch.js', () => ({
  setFallbackProxyToken: vi.fn(),
  fetchAllFeeds: vi.fn(async () => []),
  fetchFeedXml: vi.fn(async () => ''),
  fetchOneFeed: vi.fn(async (feed) => ({ feed, ok: false, entries: [], error: new Error('not mocked') })),
}));

import App from '../src/App.vue';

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

function tabButton(text) {
  const bar = el.querySelector('.admin-tabs');
  return bar ? findButton(bar, text) : null;
}

async function mountAdmin() {
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.config.errorHandler = (err) => { errors.push(err); };
  app.mount(el);
  await flush();
  findButton(el, '管理').click();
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

describe('管理画面のタブ分割', () => {
  it('既定はフィードタブで、一覧だけが出て他のパネルは出ない', async () => {
    await mountAdmin();
    expect(errors).toEqual([]);
    expect(el.querySelectorAll('.feed-card').length).toBe(FEEDS.length);
    expect(el.querySelector('.star-settings-panel')).toBeNull();
    expect(el.querySelector('.share-link-panel')).toBeNull();
    expect(tabButton('フィード').classList.contains('active')).toBe(true);
    expect(tabButton('フィード').getAttribute('aria-selected')).toBe('true');
    expect(tabButton('全体設定').classList.contains('active')).toBe(false);
  });

  it('全体設定タブを開くとスター選定のパネルだけが出る', async () => {
    await mountAdmin();
    tabButton('全体設定').click();
    await flush();
    expect(errors).toEqual([]);
    expect(el.querySelector('.star-settings-panel'), '全体設定のパネルが出る').toBeTruthy();
    expect(el.querySelectorAll('.feed-card').length).toBe(0);
    expect(el.querySelector('.share-link-panel')).toBeNull();
    expect(tabButton('全体設定').classList.contains('active')).toBe(true);
  });

  it('共有リンクタブを開くと共有リンクのパネルだけが出る', async () => {
    await mountAdmin();
    tabButton('共有リンク').click();
    await flush();
    expect(errors).toEqual([]);
    expect(el.querySelector('.share-link-panel'), '共有リンクのパネルが出る').toBeTruthy();
    expect(el.querySelectorAll('.feed-card').length).toBe(0);
    expect(el.querySelector('.star-settings-panel')).toBeNull();
    expect(tabButton('共有リンク').classList.contains('active')).toBe(true);
  });

  it('フィードタブに戻ると一覧が戻る', async () => {
    await mountAdmin();
    tabButton('全体設定').click();
    await flush();
    tabButton('フィード').click();
    await flush();
    expect(errors).toEqual([]);
    expect(el.querySelectorAll('.feed-card').length).toBe(FEEDS.length);
    expect(el.querySelector('.star-settings-panel')).toBeNull();
  });

  it('フィードタブでは編集ボタンからフォームが開く (既存の導線)', async () => {
    await mountAdmin();
    const card = el.querySelector('.feed-card');
    findButton(card, '編集').click();
    await flush();
    expect(errors).toEqual([]);
    const form = el.querySelector('.feed-form');
    expect(form, '編集フォームが開く').toBeTruthy();
    expect(form.querySelector('.feed-form-title').textContent).toContain('フィードを編集');
  });

  it('編集中に別タブへ切り替えて戻っても、フォームは開いたまま', async () => {
    await mountAdmin();
    const card = el.querySelector('.feed-card');
    findButton(card, '編集').click();
    await flush();
    expect(el.querySelector('.feed-form')).toBeTruthy();
    tabButton('共有リンク').click();
    await flush();
    expect(el.querySelector('.feed-form')).toBeNull();
    expect(el.querySelector('.share-link-panel')).toBeTruthy();
    tabButton('フィード').click();
    await flush();
    expect(errors).toEqual([]);
    expect(el.querySelector('.feed-form'), 'フォームが開いたまま戻る').toBeTruthy();
  });
});
