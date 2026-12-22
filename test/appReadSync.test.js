// 既読同期 (複数デバイス間) の App.vue 配線テスト。
// 固定したい振る舞い:
// - 背景更新 (refreshOnce) の中で同期が走り、初回はこの端末の既読が
//   種まきとして送信され、透かしが保存される。
// - pull で受けた他端末の状態が、読み直し後の画面と DB に反映される。
// - 読み取り専用 (共有リンク) では同期が一切走らない。
// - 前面復帰でも同期が試みられる (5分間引き)。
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

const READ_AT = '2026-11-20T00:00:00.000Z';
const PULLED_AT = '2026-12-01T00:00:00.000Z';

// テストごとに差し替える同期の応答。
let syncResponder = async () => ({ ok: true, states: [], watermark: 'wm-1', full: false });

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
  setStarSettings: vi.fn(async () => ({ ok: true, star_settings: null })),
  syncReadStates: vi.fn((token, body) => syncResponder(token, body)),
}));

vi.mock('../src/lib/feedFetch.js', () => ({
  setFallbackProxyToken: vi.fn(),
  fetchAllFeeds: vi.fn(async (feeds) => (feeds || []).map((feed) => ({
    feed, ok: true, unchanged: false, entries: [], complete: true, contentHash: 'h1', error: null,
  }))),
  fetchFeedXml: vi.fn(async () => ''),
  fetchOneFeed: vi.fn(async (feed) => ({ feed, ok: false, entries: [], error: new Error('not mocked') })),
}));

vi.mock('../src/config.js', () => ({
  API_URL: 'https://example.com/exec',
  GOOGLE_CLIENT_ID: 'test-client-id',
}));

import App from '../src/App.vue';
import { syncReadStates } from '../src/lib/api.js';
import {
  READ_SYNC_WATERMARK_KEY,
  deleteLocalArticles,
  getLocalMeta,
  loadLocalArticles,
  loadReadSyncOutbox,
  putLocalArticles,
  saveLocalFeeds,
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

const rec = (id, extra = {}) => ({
  id,
  feed_id: FEED_ID,
  title: id,
  link: `https://example.com/${id}`,
  published_at: '2026-11-30T00:00:00.000Z',
  fetched_at: '2026-12-01T00:00:00.000Z',
  summary: '',
  author: '',
  audio_url: '',
  audio_url_at: '',
  audio_stale: false,
  duration_sec: null,
  play_pos: 0,
  is_read: false,
  read_at: '',
  starred: false,
  star_state: '',
  ...extra,
});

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

async function flushRounds(n = 10) {
  for (let i = 0; i < n; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

async function clearLocalArticles() {
  const existing = await loadLocalArticles();
  if (existing.length) await deleteLocalArticles(existing.map((a) => a.id));
}

function mountApp() {
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.config.errorHandler = (err) => { errors.push(err); };
  app.mount(el);
}

function setSession(role) {
  localStorage.setItem(
    'reader:session:v1',
    JSON.stringify({ token: 'tok', role, expiresAt: null })
  );
}

beforeEach(() => {
  errors = [];
  document.body.innerHTML = '';
  localStorage.clear();
  syncResponder = async () => ({ ok: true, states: [], watermark: 'wm-1', full: false });
  vi.stubGlobal('Audio', FakeAudio);
  vi.clearAllMocks();
});

afterEach(async () => {
  if (app) app.unmount();
  app = null;
  if (el) el.remove();
  el = null;
  delete document.visibilityState;
  await clearLocalArticles();
});

describe('既読同期の配線 (App.vue)', () => {
  it('背景更新で初回の種まきが送信され、透かしが保存される', async () => {
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    await putLocalArticles([rec('art-read-1', { is_read: true, read_at: READ_AT })]);
    setSession('owner');

    mountApp();

    await flushUntil(() => syncReadStates.mock.calls.length >= 1);
    await flushRounds();
    const [token, body] = syncReadStates.mock.calls[0];
    expect(token).toBe('tok');
    expect(body.since).toBe('');
    expect(body.changes).toEqual([
      { article_id: 'art-read-1', is_read: true, updated_at: READ_AT },
    ]);
    // 送信できたので outbox は空になり、透かしが保存される。
    expect(await loadReadSyncOutbox()).toEqual([]);
    expect(await getLocalMeta(READ_SYNC_WATERMARK_KEY)).toBe('wm-1');
    expect(errors).toEqual([]);
  });

  it('pull で受けた状態が DB と画面に反映される', async () => {
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    await putLocalArticles([rec('art-unread-1')]);
    syncResponder = async () => ({
      ok: true,
      states: [{ article_id: 'art-unread-1', is_read: true, updated_at: PULLED_AT }],
      watermark: 'wm-2',
      full: false,
    });
    setSession('owner');

    mountApp();

    await flushUntil(async () => {
      const row = (await loadLocalArticles()).find((a) => a.id === 'art-unread-1');
      return !!row && row.is_read === true;
    });
    const row = (await loadLocalArticles()).find((a) => a.id === 'art-unread-1');
    expect(row.read_at).toBe(PULLED_AT);
    expect(row.state_at).toBe(PULLED_AT);
    // 読み直し後の画面でも既読として出る (未読バッジが付かない)。
    // カード自体は起動時の読み直しで未読のまま先に出ているため、
    // 件数が揃っただけでは同期後の再描画が済んだことにはならない。
    // DB への適用 (同期) から再描画までは非同期で、環境の速度に
    // よって数十ミリ秒遅れるので、クラスが付くこと自体を待つ。
    await flushUntil(() => el.querySelectorAll('.article-card').length === 1);
    await flushUntil(() => el.querySelector('.article-card').classList.contains('is-read'));
    expect(errors).toEqual([]);
  });

  it('前面復帰でも同期が試みられる', async () => {
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    setSession('owner');

    mountApp();
    await flushUntil(() => syncReadStates.mock.calls.length >= 1);
    await flushRounds();
    const afterBoot = syncReadStates.mock.calls.length;

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new window.Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new window.Event('visibilitychange'));

    await flushUntil(() => syncReadStates.mock.calls.length > afterBoot);
    expect(errors).toEqual([]);
  });

  it('読み取り専用では同期が一切走らない', async () => {
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    await putLocalArticles([rec('art-read-2', { is_read: true, read_at: READ_AT })]);
    setSession('readonly');

    mountApp();

    // 背景更新が一巡するまで待っても、同期は呼ばれない。
    await flushUntil(() => el.querySelectorAll('.article-card').length === 1);
    await flushRounds(20);
    expect(syncReadStates).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });
});
