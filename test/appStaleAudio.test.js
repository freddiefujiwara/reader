// stale な音声URL (印つきエピソード) のコンポーネントテスト。
// 固定したい振る舞い:
// - 保持中のエピソードには印 (ドットと aria-label) が出る。
// - タップすると、取り直しの完了を待たずに保持URLで即座に再生
//   が始まる (タップのジェスチャ内で play() を出すため)。
// - フィードの取り直しは背景で並行して行われ、新鮮な enclosure
//   が来たらレコードだけが更新される (再生中の要素の src は
//   差し替えない)。
// - 保持URLで開始できなかったら、取り直してから再生する従来
//   経路へフォールバックする。フォールバックでも開始できなけ
//   れば、音声を取り消してボタンが消え、プレイヤーも閉じる。
// - 開始できた後の再生中のエラーでは、背景の取り直しで届いた
//   新鮮なURLまで取り消さない。
// - 表示時点で6時間を超えたURLでも、ボタンは stale として出る
//   (URL は時間経過では消さない)。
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
  unreadCount: 1,
};

const GUID = 'vid-stale-1';
const KEPT_URL = 'https://example.com/kept.mp3';
const FRESH_URL = 'https://example.com/fresh.mp3';
const hoursAgoIso = (h) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();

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

vi.mock('../src/lib/feedFetch.js', () => ({
  setFallbackProxyToken: vi.fn(),
  fetchAllFeeds: vi.fn(async () => []),
  fetchFeedXml: vi.fn(async () => ''),
  fetchOneFeed: vi.fn(async (feed) => ({ feed, ok: false, entries: [], error: new Error('not mocked') })),
}));

vi.mock('../src/config.js', () => ({
  API_URL: 'https://example.com/exec',
  GOOGLE_CLIENT_ID: 'test-client-id',
}));

import App from '../src/App.vue';
import { fetchOneFeed } from '../src/lib/feedFetch.js';
import { articleId } from '../src/lib/articleId.js';
import { loadLocalArticles, saveLocalFeeds, putLocalArticles } from '../src/lib/localDb.js';

const audioInstances = [];
const playInvocations = [];
// 設定されている間、play() はその name のエラーで拒否される
// (開始チェックの打ち止め経路を再現するため)。
let playRejectName = null;
class FakeAudio extends EventTarget {
  constructor() {
    super();
    audioInstances.push(this);
    this.src = '';
    this.paused = true;
    this.ended = false;
    this.currentTime = 0;
    this.duration = Number.NaN;
    this.playbackRate = 1;
    this.preload = '';
  }

  play() {
    playInvocations.push(this);
    if (playRejectName) {
      const err = new Error(playRejectName);
      err.name = playRejectName;
      return Promise.reject(err);
    }
    this.paused = false;
    this.ended = false;
    this.dispatchEvent(new window.Event('play'));
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
    this.dispatchEvent(new window.Event('pause'));
  }

  load() {}

  removeAttribute(name) {
    if (name === 'src') this.src = '';
  }
}

let app = null;
let el = null;
let errors = [];
let staleId = null;

const latestAudio = () => audioInstances[audioInstances.length - 1];
// 直近に play() が呼ばれた要素 (アクティブ側の要素)。
const activeAudio = () => playInvocations[playInvocations.length - 1] || latestAudio();

async function flushUntil(cond, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
    if (cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error('flushUntil: 条件が満たされませんでした');
  }
}

async function seedStale(atIso) {
  staleId = await articleId(FEED_ID, GUID);
  await saveLocalFeeds([FEED]);
  await putLocalArticles([{
    id: staleId,
    feed_id: FEED_ID,
    title: '古いエピソード',
    link: 'https://example.com/vid-stale-1',
    published_at: '2026-11-15T00:00:00.000Z',
    fetched_at: '2026-11-15T00:00:00.000Z',
    summary: '',
    author: '',
    audio_url: KEPT_URL,
    audio_url_at: atIso,
    audio_stale: true,
    duration_sec: 1800,
    play_pos: 0,
    is_read: false,
    read_at: '',
  }]);
}

async function mountApp() {
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.config.errorHandler = (err) => { errors.push(err); };
  app.mount(el);
  await flushUntil(() => el.querySelectorAll('.article-card').length === 1);
}

const entry = (extra = {}) => ({
  guid: GUID,
  title: '古いエピソード',
  link: 'https://example.com/vid-stale-1',
  publishedAt: '2026-11-15T00:00:00.000Z',
  summary: '',
  author: '',
  ...extra,
});

const rowOf = async () => (await loadLocalArticles()).find((a) => a.id === staleId);

// 非同期処理 (取り込み・読み直し) が一巡するまで tick を回す。
async function settleTicks(n = 30) {
  for (let i = 0; i < n; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

beforeEach(() => {
  errors = [];
  audioInstances.length = 0;
  playInvocations.length = 0;
  playRejectName = null;
  document.body.innerHTML = '';
  localStorage.clear();
  localStorage.setItem(
    'reader:session:v1',
    JSON.stringify({ token: 'tok', role: 'owner', expiresAt: null })
  );
  vi.stubGlobal('Audio', FakeAudio);
  vi.clearAllMocks();
});

afterEach(() => {
  if (app) app.unmount();
  app = null;
  el = null;
  vi.unstubAllGlobals();
});

describe('stale なエピソードの表示', () => {
  it('保持中のボタンには印が出て、aria-label に古い旨が入る', async () => {
    await seedStale(hoursAgoIso(1));
    await mountApp();
    const btn = el.querySelector('.play-btn');
    expect(btn, '再生ボタンが出る').toBeTruthy();
    expect(btn.querySelector('.play-btn-badge'), '印のドットが出る').toBeTruthy();
    expect(btn.getAttribute('aria-label')).toContain('古くなっています');
    expect(errors).toEqual([]);
  });

  it('表示時点で6時間を超えたURLでも、ボタンは stale として出る', async () => {
    await seedStale(hoursAgoIso(7));
    await mountApp();
    const btn = el.querySelector('.play-btn');
    expect(btn, '再生ボタンが出る').toBeTruthy();
    expect(btn.querySelector('.play-btn-badge'), '印のドットが出る').toBeTruthy();
    expect(btn.getAttribute('aria-label')).toContain('古くなっています');
    expect(errors).toEqual([]);
  });
});

describe('stale なエピソードのタップ（即時開始と背景の取り直し）', () => {
  it('取り直しの完了を待たず、保持URLで再生が始まる', async () => {
    await seedStale(hoursAgoIso(1));
    let releaseFetch = null;
    fetchOneFeed.mockImplementation(() => new Promise((resolve) => { releaseFetch = resolve; }));
    await mountApp();
    el.querySelector('.play-btn').click();
    // 取り直し (fetchOneFeed) がまだ終わっていないのに、保持
    // URLで play() が呼ばれている (ジェスチャ内で開始する)。
    await flushUntil(() => latestAudio() && latestAudio().src === KEPT_URL);
    expect(fetchOneFeed).toHaveBeenCalledTimes(1);
    expect(fetchOneFeed.mock.calls[0][0].id).toBe(FEED_ID);
    expect(playInvocations.length).toBeGreaterThan(0);
    expect(el.querySelector('.player-title').textContent).toBe('古いエピソード');
    // 後片付け: 取り直しを終わらせる (enclosure は来ない)。
    releaseFetch({ feed: FEED, ok: true, error: null, entries: [entry({})] });
    await settleTicks();
    expect(errors).toEqual([]);
  });

  it('背景の取り直しで新鮮な enclosure が来たら、レコードだけが更新され、再生中のURLは差し替わらない', async () => {
    await seedStale(hoursAgoIso(1));
    fetchOneFeed.mockResolvedValue({
      feed: FEED, ok: true, error: null,
      entries: [entry({ audioUrl: FRESH_URL, durationSec: 1800 })],
    });
    await mountApp();
    el.querySelector('.play-btn').click();
    // 再生は保持URLで始まる。
    await flushUntil(() => latestAudio() && latestAudio().src === KEPT_URL);
    // 背景の取り直しが済むと、レコードが新鮮なURLへ更新され、
    // 印が消える。再生中の要素の src は保持URLのまま。
    await flushUntil(() => !el.querySelector('.play-btn-badge'));
    const row = await rowOf();
    expect(row.audio_url).toBe(FRESH_URL);
    expect(row.audio_stale).toBe(false);
    expect(latestAudio().src).toBe(KEPT_URL);
    expect(errors).toEqual([]);
  });

  it('新鮮な enclosure が来なければ、保持URLで再生し、プレイヤーにも印が出る', async () => {
    await seedStale(hoursAgoIso(1));
    fetchOneFeed.mockResolvedValue({
      feed: FEED, ok: true, error: null,
      entries: [entry({})],
    });
    await mountApp();
    el.querySelector('.play-btn').click();
    await flushUntil(() => latestAudio() && latestAudio().src === KEPT_URL);
    expect(el.querySelector('.player-stale'), 'プレイヤーに印が出る').toBeTruthy();
    expect(el.querySelector('.player-stale').textContent).toContain('古い音声URL');
    expect(errors).toEqual([]);
  });

  it('取り直し自体が失敗しても、保持URLで再生を試みる', async () => {
    await seedStale(hoursAgoIso(1));
    fetchOneFeed.mockResolvedValue({ feed: FEED, ok: false, entries: [], error: new Error('network') });
    await mountApp();
    el.querySelector('.play-btn').click();
    await flushUntil(() => latestAudio() && latestAudio().src === KEPT_URL);
    expect(errors).toEqual([]);
  });

  it('保持URLで開始できなかったら、取り直し経路へフォールバックして新鮮なURLで再生する', async () => {
    await seedStale(hoursAgoIso(1));
    let releaseFetch = null;
    fetchOneFeed.mockImplementation(() => new Promise((resolve) => { releaseFetch = resolve; }));
    await mountApp();
    el.querySelector('.play-btn').click();
    await flushUntil(() => latestAudio() && latestAudio().src === KEPT_URL);
    // 保持URLでの開始が要素エラーで失敗した。フォールバックは
    // 進行中の取り直しの完了を待ってから再生し直す。
    activeAudio().dispatchEvent(new window.Event('error'));
    releaseFetch({
      feed: FEED, ok: true, error: null,
      entries: [entry({ audioUrl: FRESH_URL, durationSec: 1800 })],
    });
    await flushUntil(() => latestAudio() && latestAudio().src === FRESH_URL);
    expect(fetchOneFeed).toHaveBeenCalledTimes(1);
    const row = await rowOf();
    expect(row.audio_url).toBe(FRESH_URL);
    expect(row.audio_stale).toBe(false);
    expect(errors).toEqual([]);
  });

  it('保持URLの開始が開始チェックで打ち止めになったら、取り直し経路へフォールバックする', async () => {
    await seedStale(hoursAgoIso(1));
    let releaseFetch = null;
    fetchOneFeed.mockImplementation(() => new Promise((resolve) => { releaseFetch = resolve; }));
    await mountApp();
    // play() が NotAllowedError で拒否され続ける状態でタップする。
    // 再発行→フォールバック先なし→打ち止め、まで進む。
    playRejectName = 'NotAllowedError';
    el.querySelector('.play-btn').click();
    await flushUntil(() => latestAudio() && latestAudio().src === KEPT_URL);
    await flushUntil(() => playInvocations.length >= 2);
    await settleTicks(5);
    expect(el.querySelector('.player-bar'), '打ち止めでもプレイヤーは残る').toBeTruthy();
    // 拒否が解け、取り直しで新鮮な enclosure が来たら、
    // フォールバックがそのURLで再生し直す。
    playRejectName = null;
    releaseFetch({
      feed: FEED, ok: true, error: null,
      entries: [entry({ audioUrl: FRESH_URL, durationSec: 1800 })],
    });
    await flushUntil(() => latestAudio() && latestAudio().src === FRESH_URL);
    expect(fetchOneFeed).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });

  it('フォールバックでも開始できなかったら、音声を取り消してボタンが消え、プレイヤーが閉じる', async () => {
    await seedStale(hoursAgoIso(1));
    fetchOneFeed.mockResolvedValue({ feed: FEED, ok: false, entries: [], error: new Error('network') });
    await mountApp();
    el.querySelector('.play-btn').click();
    await flushUntil(() => latestAudio() && latestAudio().src === KEPT_URL);
    expect(el.querySelector('.player-bar'), 'プレイヤーが出ている').toBeTruthy();

    // 1回目のエラー: フォールバックが取り直し (失敗) を経て、
    // 保持URLでもう一度開始を試みる。
    const playsBefore = playInvocations.length;
    activeAudio().dispatchEvent(new window.Event('error'));
    await flushUntil(() => playInvocations.length > playsBefore);
    expect(el.querySelector('.player-bar'), 'フォールバックの再試行中はプレイヤーが残る').toBeTruthy();

    // 2回目のエラー: もうフォールバックはなく、従来どおり音声を
    // 取り消してプレイヤーが閉じる。
    activeAudio().dispatchEvent(new window.Event('error'));
    await flushUntil(() => !el.querySelector('.player-bar') && !el.querySelector('.play-btn'));
    const row = await rowOf();
    expect(row.audio_url).toBe('');
    expect(row.audio_stale).toBe(false);
    expect(errors).toEqual([]);
  });

  it('開始できた後の再生中のエラーでは、背景で届いた新鮮なURLを取り消さない', async () => {
    await seedStale(hoursAgoIso(1));
    fetchOneFeed.mockResolvedValue({
      feed: FEED, ok: true, error: null,
      entries: [entry({ audioUrl: FRESH_URL, durationSec: 1800 })],
    });
    await mountApp();
    el.querySelector('.play-btn').click();
    await flushUntil(() => latestAudio() && latestAudio().src === KEPT_URL);
    // 再生が始まったことにする ('playing')。その後、背景の
    // 取り直しでレコードが新鮮なURLへ進む。
    activeAudio().dispatchEvent(new window.Event('playing'));
    await flushUntil(() => !el.querySelector('.play-btn-badge'));
    expect((await rowOf()).audio_url).toBe(FRESH_URL);
    // 再生中の保持URLがエラーになっても、レコードの新鮮なURLは
    // 取り消されず、プレイヤーとボタンも残る。
    activeAudio().dispatchEvent(new window.Event('error'));
    await settleTicks(10);
    expect(el.querySelector('.player-bar'), 'プレイヤーは残る').toBeTruthy();
    expect(el.querySelector('.play-btn'), 'ボタンは残る').toBeTruthy();
    const row = await rowOf();
    expect(row.audio_url).toBe(FRESH_URL);
    expect(errors).toEqual([]);
  });
});
