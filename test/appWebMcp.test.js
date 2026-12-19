// WebMCP: App が起動時に読み取り専用ツールを登録し、アンマウントで
// 解除することを固定する。ハーネスは appReadonly と同じ。
import 'fake-indexeddb/auto';
import { flushRound, flushUntil } from './helpers/flush.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp } from 'vue';

const FEED_A = {
  id: 'b81e59da11f890d2', // https://feeds.rebuild.fm/rebuildfm のハッシュID
  title: 'Rebuild',
  url: 'https://feeds.rebuild.fm/rebuildfm',
  category: 'ポッドキャスト',
  lastStatus: '200',
  lastError: '',
  lastFetchedAt: '2026-11-15T01:00:00.000Z',
  unreadCount: 1,
};
const FEED_B = {
  id: '33452296be85fdbc', // https://example.com/x.freddie.xml のハッシュID
  title: 'X freddie',
  url: 'https://example.com/x.freddie.xml',
  category: 'private',
  lastStatus: '200',
  lastError: '',
  lastFetchedAt: '2026-11-15T01:00:00.000Z',
  unreadCount: 1,
};

let serverFeeds = [];

vi.mock('../src/lib/api.js', () => ({
  setStar: vi.fn(async () => ({ ok: true })),
  deleteFeed: vi.fn(async () => ({ ok: true })),
  exchangeSession: vi.fn(async () => ({ ok: true })),
  exchangeShare: vi.fn(async () => ({ ok: true })),
  listArticles: vi.fn(async () => ({
    ok: true,
    feeds: serverFeeds.map((f) => ({ ...f })),
    articles: [],
  })),
  listFeeds: vi.fn(async () => ({ ok: true, feeds: serverFeeds.map((f) => ({ ...f })) })),
  getShareLinkStatus: vi.fn(async () => ({ ok: true, active: false, expiresAt: null })),
  getFeedStats: vi.fn(async () => ({ ok: true, stats: {} })),
  issueShareLink: vi.fn(async () => ({ ok: true, token: 'dummy-share-token', expiresAt: '2026-12-16T05:47:00.000Z' })),
  revokeShareLink: vi.fn(async () => ({ ok: true })),
  logEvents: vi.fn(async () => ({ ok: true, saved: 0 })),
  reorderFeeds: vi.fn(async () => ({ ok: true })),
  saveFeed: vi.fn(async () => ({ ok: true })),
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
import { saveLocalFeeds, putLocalArticles } from '../src/lib/localDb.js';

const rec = (id, feedId, title) => ({
  id,
  feed_id: feedId,
  title,
  link: `https://example.com/${id}`,
  published_at: '2026-11-14T00:00:00.000Z',
  fetched_at: '2026-11-15T00:00:00.000Z',
  summary: '',
  author: '',
  audio_url: '',
  duration_sec: 0,
  play_pos: 0,
  is_read: false,
  read_at: '',
});

let app = null;
let el = null;
let registered = [];

beforeEach(() => {
  registered = [];
  document.body.innerHTML = '';
  window.scrollTo = () => {};
  window.history.pushState(null, '', '/');
  localStorage.clear();
  localStorage.setItem(
    'reader:session:v1',
    JSON.stringify({ token: 'tok-readonly', role: 'readonly', expiresAt: null })
  );
  document.modelContext = {
    registerTool(tool, options) { registered.push({ tool, options }); },
  };
  vi.clearAllMocks();
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  el = null;
  delete document.modelContext;
});

const toolByName = (name) => registered.find((r) => r.tool.name === name).tool;

describe('WebMCP ツールの登録', () => {
  it('起動時に3つのツールを登録し、画面の記事を返し、アンマウントで解除する', async () => {
    serverFeeds = [{ ...FEED_A }, { ...FEED_B }];
    await saveLocalFeeds([{ ...FEED_A }, { ...FEED_B }]);
    await putLocalArticles([rec('art-a', FEED_A.id, '記事A'), rec('art-b', FEED_B.id, '記事B')]);
    el = document.createElement('div');
    document.body.appendChild(el);
    app = createApp(App);
    app.mount(el);
    expect(registered.map((r) => r.tool.name)).toEqual(['list_feeds', 'list_articles', 'get_article']);

    let out = null;
    await flushUntil(async () => {
      out = await toolByName('list_articles').execute({});
      return out.articles && out.articles.length === 2;
    });
    expect(out.articles.map((a) => a.title).sort()).toEqual(['記事A', '記事B']);
    const feeds = await toolByName('list_feeds').execute({});
    expect(feeds.feeds.map((f) => f.title).sort()).toEqual(['Rebuild', 'X freddie']);

    const signal = registered[0].options.signal;
    expect(signal.aborted).toBe(false);
    app.unmount();
    app = null;
    expect(signal.aborted).toBe(true);
  });
});
