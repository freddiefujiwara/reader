// 取得方式の学習 (直接 / プロキシ) の App.vue 配線テスト。
// 固定したい振る舞い:
// - 背景更新の取得結果 (fetchMode / directAttempted) が端末の学習
//   記録 (meta) へ残り、印が変わった分は未報告分へ積まれる。
// - 未報告分は次回の背景更新の list リクエストに相乗りして送られ、
//   送れたら消える。
// - サーバー (list 応答の fetchMode) の値が正で、端末の記録を
//   上書きする。取得計画 (fetchPlanFor) は記録から決まる。
// - 両方失敗した回は印を変えない (時刻だけが進む)。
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
  unreadCount: 0,
};

// テストごとに差し替える応答。
let listFeeds = [FEED];
let fetchResults = null;

vi.mock('../src/lib/api.js', () => ({
  setStar: vi.fn(async () => ({ ok: true })),
  deleteFeed: vi.fn(async () => ({ ok: true })),
  exchangeSession: vi.fn(async () => ({ ok: true })),
  exchangeShare: vi.fn(async () => ({ ok: true })),
  listArticles: vi.fn(async () => ({ ok: true, feeds: listFeeds, articles: [] })),
  listFeeds: vi.fn(async () => ({ ok: true, feeds: listFeeds })),
  getShareLinkStatus: vi.fn(async () => ({ ok: true, active: false, expiresAt: null })),
  getFeedStats: vi.fn(async () => ({ ok: true, stats: {} })),
  getFetchProxyToken: vi.fn(async () => ({ ok: true, token: '' })),
  issueShareLink: vi.fn(async () => ({ ok: true, token: 'dummy-share-token', expiresAt: '2026-12-16T05:47:00.000Z' })),
  revokeShareLink: vi.fn(async () => ({ ok: true })),
  logEvents: vi.fn(async () => ({ ok: true, saved: 0 })),
  reorderFeeds: vi.fn(async () => ({ ok: true })),
  saveFeed: vi.fn(async () => ({ ok: true, feed: FEED })),
  setStarSettings: vi.fn(async () => ({ ok: true, star_settings: null })),
  syncReadStates: vi.fn(async () => ({ ok: true, states: [], watermark: 'wm-1', full: false })),
}));

vi.mock('../src/lib/feedFetch.js', () => ({
  setFallbackProxyToken: vi.fn(),
  fetchAllFeeds: vi.fn(async (feeds, opts) => (feeds || []).map((feed) => {
    // 計画はフィードごとに評価して結果へ写し、テストから検証できる
    // ようにする。
    const plan = opts && typeof opts.fetchPlanFor === 'function' ? opts.fetchPlanFor(feed) : null;
    const base = fetchResults && fetchResults[feed.id]
      ? fetchResults[feed.id]
      : { ok: true, fetchMode: null, directAttempted: false };
    return {
      feed, unchanged: false, entries: [], complete: true, contentHash: 'h1', error: null, plan, ...base,
    };
  })),
  fetchFeedXml: vi.fn(async () => ''),
  fetchOneFeed: vi.fn(async (feed) => ({ feed, ok: false, entries: [], error: new Error('not mocked') })),
}));

vi.mock('../src/config.js', () => ({
  API_URL: 'https://example.com/exec',
  GOOGLE_CLIENT_ID: 'test-client-id',
}));

import App from '../src/App.vue';
import { listArticles } from '../src/lib/api.js';
import { fetchAllFeeds } from '../src/lib/feedFetch.js';
import {
  FEED_FETCH_MODES_KEY,
  FEED_FETCH_MODE_REPORTS_KEY,
  getLocalMeta,
  setLocalMeta,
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

async function flushRounds(n = 10) {
  for (let i = 0; i < n; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

function mountApp() {
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.config.errorHandler = (err) => { errors.push(err); };
  app.mount(el);
}

function unmountApp() {
  if (app) app.unmount();
  app = null;
  if (el) el.remove();
  el = null;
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
  listFeeds = [FEED];
  fetchResults = null;
  vi.stubGlobal('Audio', FakeAudio);
  vi.clearAllMocks();
});

afterEach(async () => {
  unmountApp();
  delete document.visibilityState;
});

describe('取得方式の学習の配線 (App.vue)', () => {
  it('取得結果が記録と未報告分へ残り、次回の list に相乗りして送られて消える', async () => {
    fetchResults = { [FEED_ID]: { ok: true, fetchMode: 'proxy', directAttempted: true } };
    setSession('owner');

    mountApp();
    await flushUntil(async () => {
      const reports = await getLocalMeta(FEED_FETCH_MODE_REPORTS_KEY);
      return reports && reports[FEED_ID] === 'proxy';
    });
    const records = await getLocalMeta(FEED_FETCH_MODES_KEY);
    expect(records[FEED_ID].mode).toBe('proxy');
    expect(typeof records[FEED_ID].lastDirectAt).toBe('string');
    expect(records[FEED_ID].lastDirectAt).not.toBe('');
    // 1回目の list では、まだ報告するものが無い。
    expect(listArticles.mock.calls[0][1].fetchModeReports).toEqual({});
    unmountApp();

    // 2回目の背景更新で、未報告分が list に相乗りし、送れたら消える。
    listArticles.mockClear();
    mountApp();
    await flushUntil(() => listArticles.mock.calls.length >= 1);
    await flushUntil(async () => {
      const reports = await getLocalMeta(FEED_FETCH_MODE_REPORTS_KEY);
      return reports && Object.keys(reports).length === 0;
    });
    expect(listArticles.mock.calls[0][1].fetchModeReports).toEqual({ [FEED_ID]: 'proxy' });
    // 背景更新が完了するまで待ってから終える (更新の非同期処理が
    // 次のテストの時間枠へ漏れると、そちらの観測を汚すため)。
    await flushUntil(() => fetchAllFeeds.mock.calls.length >= 2);
    await flushRounds(20);
    unmountApp();
    expect(errors).toEqual([]);
  });

  it('サーバーの fetchMode が端末の記録を上書きし、計画は記録から決まる', async () => {
    await setLocalMeta(FEED_FETCH_MODES_KEY, {
      [FEED_ID]: { mode: 'direct', lastDirectAt: '' },
    });
    listFeeds = [{ ...FEED, fetchMode: 'proxy' }];
    fetchResults = { [FEED_ID]: { ok: true, fetchMode: null, directAttempted: false } };
    setSession('owner');

    mountApp();
    await flushUntil(() => fetchAllFeeds.mock.calls.length >= 1);
    await flushRounds();
    // 計画は上書き後の記録 (proxy・直接試行の記録なし) から決まる。
    const allResults = await Promise.all(fetchAllFeeds.mock.results.map((r) => r.value));
    const plans = allResults.map((results) => results[0].plan);
    expect(plans).toContainEqual({ mode: 'proxy', probe: true });
    const records = await getLocalMeta(FEED_FETCH_MODES_KEY);
    expect(records[FEED_ID].mode).toBe('proxy');
    // サーバーと同じ値が確定しただけなので、報告は積まれない。
    const reports = await getLocalMeta(FEED_FETCH_MODE_REPORTS_KEY);
    expect(reports == null || reports[FEED_ID] === undefined).toBe(true);
    unmountApp();
    expect(errors).toEqual([]);
  });

  it('両方失敗した回は印を変えず、直接を試した時刻だけが進む', async () => {
    await setLocalMeta(FEED_FETCH_MODES_KEY, {
      [FEED_ID]: { mode: 'direct', lastDirectAt: '2026-12-01T00:00:00.000Z' },
    });
    fetchResults = { [FEED_ID]: { ok: false, fetchMode: null, directAttempted: true } };
    setSession('owner');

    mountApp();
    await flushUntil(async () => {
      const records = await getLocalMeta(FEED_FETCH_MODES_KEY);
      return records && records[FEED_ID] && records[FEED_ID].lastDirectAt !== '2026-12-01T00:00:00.000Z';
    });
    const records = await getLocalMeta(FEED_FETCH_MODES_KEY);
    expect(records[FEED_ID].mode).toBe('direct');
    const reports = await getLocalMeta(FEED_FETCH_MODE_REPORTS_KEY);
    expect(reports == null || reports[FEED_ID] === undefined).toBe(true);
    unmountApp();
    expect(errors).toEqual([]);
  });
});
