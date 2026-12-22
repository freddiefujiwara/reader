// 音声抽出 (yt-audio) のクライアント側依頼の App.vue 配線テスト。
// 固定したい振る舞い:
// - 背景更新 (refreshOnce) の読み直し後に、表示中の記事一覧で
//   requestAudioTriggers が呼ばれる。
// - list 応答の audioTrigger (依頼設定) が setAudioTriggerConfig へ
//   そのまま渡る (オーナー応答にだけ含まれる前提)。
// - スターを付けると、その動画について fireAudioTriggerNow が
//   その場で呼ばれる。外したときは呼ばれない。
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';

// https://www.youtube.com/channel/UCabcdefghij1234567890 のハッシュID。
const YT_FEED_ID = '3995346beb8a4c3f';
const FEED = {
  id: YT_FEED_ID,
  title: 'YTチャンネル',
  url: 'https://www.youtube.com/channel/UCabcdefghij1234567890',
  fetchUrl: 'https://example.com/rss/yt',
  category: '音楽',
  lastStatus: '200',
  lastError: '',
  lastFetchedAt: '',
  unreadCount: 0,
};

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
  syncReadStates: vi.fn(async () => ({ ok: true, states: [], watermark: 'wm-1', full: false })),
}));

vi.mock('../src/lib/feedFetch.js', () => ({
  setFallbackProxyToken: vi.fn(),
  fetchAllFeeds: vi.fn(async (feeds) => (feeds || []).map((feed) => ({
    feed, ok: true, unchanged: false, entries: [], complete: true, contentHash: 'h1', error: null,
  }))),
  fetchFeedXml: vi.fn(async () => ''),
  fetchOneFeed: vi.fn(async (feed) => ({ feed, ok: false, entries: [], error: new Error('not mocked') })),
}));

vi.mock('../src/lib/audioTrigger.js', () => ({
  requestAudioTriggers: vi.fn(async () => ({ fired: [] })),
  fireAudioTriggerNow: vi.fn(async () => true),
  setAudioTriggerConfig: vi.fn(),
}));

vi.mock('../src/config.js', () => ({
  API_URL: 'https://example.com/exec',
  GOOGLE_CLIENT_ID: 'test-client-id',
}));

import App from '../src/App.vue';
import { listArticles, setStar } from '../src/lib/api.js';
import { fireAudioTriggerNow, requestAudioTriggers, setAudioTriggerConfig } from '../src/lib/audioTrigger.js';
import {
  deleteLocalArticles,
  loadLocalArticles,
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
  feed_id: YT_FEED_ID,
  title: id,
  link: 'https://www.youtube.com/watch?v=vidStar0001',
  published_at: '2026-11-30T00:00:00.000Z',
  fetched_at: '2026-12-01T00:00:00.000Z',
  summary: '',
  content: '',
  author: '',
  audio_url: '',
  audio_url_at: '',
  audio_stale: false,
  duration_sec: null,
  play_pos: 0,
  is_read: false,
  read_at: '',
  state_at: '',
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

function cardByTitle(title) {
  return [...el.querySelectorAll('.article-card')]
    .find((card) => card.querySelector('.article-title')?.textContent.includes(title)) || null;
}

beforeEach(() => {
  errors = [];
  document.body.innerHTML = '';
  localStorage.clear();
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

describe('音声抽出の依頼 (App.vue)', () => {
  it('背景更新の読み直し後に、スター付き記事を含む一覧で依頼が走る', async () => {
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    await putLocalArticles([rec('art-starred', { starred: true })]);
    setSession('owner');

    mountApp();
    await flushUntil(() => requestAudioTriggers.mock.calls.length >= 1);

    const articles = requestAudioTriggers.mock.calls[0][0];
    const target = articles.find((a) => a.id === 'art-starred');
    expect(target, '依頼対象の一覧にスター付き記事が含まれる').toBeTruthy();
    expect(target.starred).toBe(true);
    expect(target.audioUrl).toBe('');
    expect(errors).toEqual([]);
  });

  it('スターを付けると、その動画の即時依頼が走る', async () => {
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    await putLocalArticles([rec('art-plain')]);
    setSession('owner');

    mountApp();
    await flushUntil(() => cardByTitle('art-plain')?.querySelector('.star-btn'));
    cardByTitle('art-plain').querySelector('.star-btn').click();

    await flushUntil(() => fireAudioTriggerNow.mock.calls.length >= 1);
    expect(fireAudioTriggerNow.mock.calls[0][0].link).toBe('https://www.youtube.com/watch?v=vidStar0001');
    expect(errors).toEqual([]);
  });

  it('スターを外したときは即時依頼は走らない', async () => {
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    await putLocalArticles([rec('art-starred', {
      starred: true,
      star_state: 'on',
      audio_url: 'https://relay.example/vidStar0001',
      audio_url_at: '2026-12-01T00:00:00.000Z',
    })]);
    setSession('owner');

    mountApp();
    await flushUntil(() => cardByTitle('art-starred')?.querySelector('.star-btn'));
    cardByTitle('art-starred').querySelector('.star-btn').click();

    await flushUntil(() => setStar.mock.calls.length >= 1);
    await flushRounds(10);
    expect(fireAudioTriggerNow.mock.calls.length).toBe(0);
    expect(errors).toEqual([]);
  });

  it('list 応答の audioTrigger が依頼設定として取り込まれる', async () => {
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    setSession('owner');
    listArticles.mockResolvedValueOnce({
      ok: true,
      feeds: [FEED],
      articles: [],
      audioTrigger: { baseUrl: 'https://ze.example', token: 'token-1' },
    });

    mountApp();
    await flushUntil(() => setAudioTriggerConfig.mock.calls.length >= 1);

    expect(setAudioTriggerConfig.mock.calls[0][0])
      .toEqual({ baseUrl: 'https://ze.example', token: 'token-1' });
    expect(errors).toEqual([]);
  });

  it('list 応答に audioTrigger が無ければ設定なしで取り込まれる', async () => {
    await clearLocalArticles();
    await saveLocalFeeds([FEED]);
    setSession('readonly');

    mountApp();
    await flushUntil(() => setAudioTriggerConfig.mock.calls.length >= 1);

    expect(setAudioTriggerConfig.mock.calls[0][0]).toBeUndefined();
    expect(errors).toEqual([]);
  });
});
