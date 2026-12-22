// 記事が1件も無いフィードの再取り込み (App.vue の背景更新) の
// コンポーネントテスト。
// 固定したい振る舞い:
// - 内容ハッシュが前回と同じ (unchanged) でも、端末にそのフィードの
//   記事が1件も無ければ、ハッシュを渡さず取り込み直す。記事が消えた
//   フィードが、内容が変わらない限り二度と戻らないのを防ぐ
//   (2026-12-02 じょにぃちゃんねるの障害)。
// - 記事があるフィードでは従来どおり取り込みを省く (unchanged)。
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';

// https://feeds.rebuild.fm/rebuildfm のハッシュID (feedHash で固定済み)。
const FEED_ID = 'b81e59da11f890d2';
const FEED = {
  id: FEED_ID,
  title: 'Rebuild',
  url: 'https://feeds.rebuild.fm/rebuildfm',
  category: 'ポッドキャスト',
  enabled: true,
  lastStatus: '200',
  lastError: '',
  lastFetchedAt: '',
  unreadCount: 0,
};

const CONTENT_HASH = 'same-hash';

function daysAgoIso(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

// 取得側が返すエントリ。公開が保持期間 (60日) より新しいので、
// 過去分ガード (未指定 = skip) でも取り込まれる。
const ENTRIES = [
  {
    guid: 'ep-new-1', link: 'https://example.com/ep-new-1', title: '新しいエピソード1',
    publishedAt: daysAgoIso(1), summary: '', author: '', audioUrl: 'https://example.com/ep-new-1.mp3', durationSec: 1200,
  },
  {
    guid: 'ep-new-2', link: 'https://example.com/ep-new-2', title: '新しいエピソード2',
    publishedAt: daysAgoIso(2), summary: '', author: '', audioUrl: 'https://example.com/ep-new-2.mp3', durationSec: 1500,
  },
];

vi.mock('../src/lib/api.js', () => ({
  setStar: vi.fn(async () => ({ ok: true })),
  deleteFeed: vi.fn(async () => ({ ok: true })),
  exchangeSession: vi.fn(async () => ({ ok: true })),
  exchangeShare: vi.fn(async () => ({ ok: true })),
  listArticles: vi.fn(async () => ({ ok: true, feeds: [FEED], articles: [] })),
  listFeeds: vi.fn(async () => ({ ok: true, feeds: [FEED] })),
  getShareLinkStatus: vi.fn(async () => ({ ok: true, active: false, expiresAt: null })),
  getFeedStats: vi.fn(async () => ({ ok: true, stats: {} })),
  getFetchProxyToken: vi.fn(async () => ({ ok: true, token: '' })),
  issueShareLink: vi.fn(async () => ({ ok: true, token: 'dummy-share-token', expiresAt: '2026-12-16T05:47:00.000Z' })),
  revokeShareLink: vi.fn(async () => ({ ok: true })),
  logEvents: vi.fn(async () => ({ ok: true, saved: 0 })),
  reorderFeeds: vi.fn(async () => ({ ok: true })),
  saveFeed: vi.fn(async () => ({ ok: true, feed: FEED })),
}));

// 実物の fetchOneFeed と同じく、contentHashFor が返した前回ハッシュと
// URL が今回と一致すれば unchanged、無ければ (null 含む) パースして
// エントリを返す、という形に寄せる。
vi.mock('../src/lib/feedFetch.js', () => ({
  setFallbackProxyToken: vi.fn(),
  fetchAllFeeds: vi.fn(async (feeds, opts) => (feeds || []).map((feed) => {
    const known = opts && typeof opts.contentHashFor === 'function' ? opts.contentHashFor(feed) : null;
    const fetchUrl = feed.fetchUrl || feed.url;
    if (known && known.hash === CONTENT_HASH && known.url === fetchUrl) {
      return { feed, ok: true, unchanged: true, entries: [], complete: true, contentHash: CONTENT_HASH, error: null };
    }
    return { feed, ok: true, unchanged: false, entries: ENTRIES, complete: true, contentHash: CONTENT_HASH, error: null };
  })),
  fetchFeedXml: vi.fn(async () => ''),
  fetchOneFeed: vi.fn(async (feed) => ({ feed, ok: false, entries: [], error: new Error('not mocked') })),
}));

vi.mock('../src/config.js', () => ({
  API_URL: 'https://example.com/exec',
  GOOGLE_CLIENT_ID: 'test-client-id',
}));

import App from '../src/App.vue';
import {
  FEED_CONTENT_HASHES_KEY,
  loadLocalArticles, saveLocalFeeds, putLocalArticles, deleteLocalArticles, setLocalMeta,
} from '../src/lib/localDb.js';

class FakeAudio extends EventTarget {
  constructor() {
    super();
    this.src = '';
    this.paused = true;
    this.ended = false;
    this.currentTime = 0;
    this.duration = Number.NaN;
    this.playbackRate = 1;
    this.preload = '';
  }

  play() {
    this.paused = false;
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
  }

  load() {}

  removeAttribute(name) {
    if (name === 'src') this.src = '';
  }
}

let app = null;
let el = null;
let errors = [];

async function flushUntil(cond, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
    if (await cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error('flushUntil: 条件が満たされませんでした');
  }
}

async function clearLocalArticles() {
  const existing = await loadLocalArticles();
  if (existing.length) await deleteLocalArticles(existing.map((a) => a.id));
}

async function seedStoredHash() {
  await setLocalMeta(FEED_CONTENT_HASHES_KEY, {
    [FEED_ID]: { hash: CONTENT_HASH, url: FEED.url },
  });
}

function mountApp() {
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.config.errorHandler = (err) => { errors.push(err); };
  app.mount(el);
}

beforeEach(() => {
  errors = [];
  document.body.innerHTML = '';
  localStorage.clear();
  localStorage.setItem(
    'reader:session:v1',
    JSON.stringify({ token: 'tok', role: 'owner', expiresAt: null })
  );
  vi.stubGlobal('Audio', FakeAudio);
  vi.clearAllMocks();
});

afterEach(async () => {
  if (app) app.unmount();
  app = null;
  if (el) el.remove();
  el = null;
  await clearLocalArticles();
});

describe('記事が無いフィードは内容が同じでも取り込み直す', () => {
  it('保存済みハッシュがあっても、ローカル記事が0件なら取り込まれて記事が現れる', async () => {
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    await seedStoredHash();

    mountApp();

    // 取り込みが走り、2件のカードが現れる (unchanged で省かれると
    // 0件のままになり、この条件は満たされない)。
    await flushUntil(() => el.querySelectorAll('.article-card').length === 2);
    const rows = (await loadLocalArticles()).filter((a) => a.feed_id === FEED_ID);
    expect(rows.length).toBe(2);
    expect(rows.map((a) => a.title).sort()).toEqual(['新しいエピソード1', '新しいエピソード2']);
    expect(errors).toEqual([]);
  });

  it('ローカル記事があるフィードでは、従来どおり取り込みが省かれる', async () => {
    const staleAt = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    await seedStoredHash();
    await putLocalArticles([{
      id: 'ep-kept',
      feed_id: FEED_ID,
      title: '残っているエピソード',
      link: 'https://example.com/ep-kept',
      published_at: daysAgoIso(3),
      fetched_at: daysAgoIso(3),
      summary: '',
      author: '',
      audio_url: 'https://example.com/ep-kept.mp3',
      audio_url_at: staleAt,
      audio_stale: false,
      duration_sec: 1800,
      play_pos: 0,
      is_read: false,
      read_at: '',
    }]);

    mountApp();

    // unchanged の経路 (音声URLの受け取り時刻だけ進む) が済むまで待つ。
    await flushUntil(async () => {
      const row = (await loadLocalArticles()).find((a) => a.id === 'ep-kept');
      return !!row && row.audio_url_at !== staleAt;
    });
    // 取得側のエントリは取り込まれず、既存の1件だけが残る。
    const rows = (await loadLocalArticles()).filter((a) => a.feed_id === FEED_ID);
    expect(rows.map((a) => a.id)).toEqual(['ep-kept']);
    expect(el.querySelectorAll('.article-card').length).toBe(1);
    expect(errors).toEqual([]);
  });
});
