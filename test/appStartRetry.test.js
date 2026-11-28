// 遷移直後の再生開始チェック (開始ウォッチドッグ) のコンポーネント
// テスト。API と取得経路だけをモックし、記事は IndexedDB
// (fake-indexeddb) へ種まきして実際の App をマウントする。
// 固定したい振る舞い:
// - 曲の終了遷移 (役割交代) で新しい側の play() が NotAllowedError
//   で拒否されたら、失敗として曲を飛ばさず、その場で再発行し、
//   それでも始まらなければ直前まで鳴っていた要素へ読み直して
//   再生する (フォールバック)。
// - フォールバック先でも拒否されたら打ち止め、診断
//   (play_rejected_* / start_retry / start_fallback /
//   start_failed) が理由つきで残る。
// - 正常に開始した場合は、再発行もフォールバックも起きない。
// - play() が解決しても 'playing' が来ない場合は、タイマーの
//   tick で再発行され、フォールバック先が無ければ打ち止める。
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
  unreadCount: 2,
};

const rec = (id, title, published_at, audio_url) => ({
  id,
  feed_id: FEED_ID,
  title,
  link: `https://example.com/${id}`,
  published_at,
  fetched_at: '2026-11-15T00:00:00.000Z',
  summary: '',
  author: '',
  audio_url,
  duration_sec: 1800,
  play_pos: 0,
  is_read: false,
  read_at: '',
});
const EP1 = rec('ep-1', 'エピソード1', '2026-11-14T00:00:00.000Z', 'https://example.com/ep1.mp3');
const EP2 = rec('ep-2', 'エピソード2', '2026-11-13T00:00:00.000Z', 'https://example.com/ep2.mp3');

vi.mock('../src/lib/api.js', () => ({
  setStar: vi.fn(async () => ({ ok: true })),
  deleteFeed: vi.fn(async () => ({ ok: true })),
  exchangeSession: vi.fn(async () => ({ ok: true })),
  exchangeShare: vi.fn(async () => ({ ok: true })),
  listArticles: vi.fn(async () => ({ ok: true, feeds: [FEED], articles: [] })),
  listFeeds: vi.fn(async () => ({ ok: true, feeds: [FEED] })),
  getShareLinkStatus: vi.fn(async () => ({ ok: true, active: false, expiresAt: null })),
  getFeedStats: vi.fn(async () => ({ ok: true, stats: {} })),
  issueShareLink: vi.fn(async () => ({ ok: true, token: 'dummy-share-token', expiresAt: '2026-12-16T05:47:00.000Z' })),
  revokeShareLink: vi.fn(async () => ({ ok: true })),
  logEvents: vi.fn(async () => ({ ok: true, saved: 0 })),
  reorderFeeds: vi.fn(async () => ({ ok: true })),
  saveFeed: vi.fn(async () => ({ ok: true, feed: FEED })),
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
import { logEvents } from '../src/lib/api.js';
import { loadLocalArticles, saveLocalFeeds, putLocalArticles, deleteLocalArticles } from '../src/lib/localDb.js';

// 要素ごとに play() の振る舞いを差し替えられるスタブ。
// playHook (要素を受け取り、拒否するエラーの name か null を返す)
// が name を返した間は、その要素の play() が拒否される。
const audioInstances = [];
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
    this.playCalls = 0;
    this.playHook = null;
  }

  play() {
    this.playCalls += 1;
    const rejectName = this.playHook ? this.playHook(this) : null;
    if (rejectName) {
      const err = new Error(rejectName);
      err.name = rejectName;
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

// logEvents へ渡ったイベントをすべて平らに集める。
const sentEvents = () => logEvents.mock.calls.flatMap((c) => c[1]);
const eventsOf = (type, articleId) => sentEvents()
  .filter((e) => e.type === type && (!articleId || e.article_id === articleId));

const flush = async () => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

async function flushUntil(cond, timeoutMs = 5000) {
  const start = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
    if (cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error('flushUntil: 条件が満たされませんでした');
  }
}

async function mountWith(records) {
  const existing = await loadLocalArticles();
  if (existing.length) await deleteLocalArticles(existing.map((a) => a.id));
  await saveLocalFeeds([FEED]);
  await putLocalArticles(records.map((r) => ({ ...r })));
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.config.errorHandler = (err) => { errors.push(err); };
  app.mount(el);
  await flushUntil(() => el.querySelectorAll('.article-card').length === records.length);
}

async function startCard(idx) {
  el.querySelectorAll('.article-card')[idx].querySelector('.play-btn').click();
  await flush();
  return el.querySelector('.player-bar');
}

// 指定した要素で曲が終わったことにする (appPlayer の fireEnded と
// 同じ作りだが、交代後はアクティブな要素が最新とは限らないため
// 要素を明示する)。
async function endDeck(deck) {
  deck.ended = true;
  deck.paused = true;
  deck.dispatchEvent(new window.Event('ended'));
  await flush();
}

beforeEach(() => {
  errors = [];
  audioInstances.length = 0;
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

describe('遷移直後に play() がブロックされたときの開始チェック', () => {
  // EP1 を deckA で再生し ('playing' で先読みが deckB へ張られる)、
  // 終了で役割交代して EP2 が deckB へ移る形を作る。
  async function startAndPreload() {
    await mountWith([EP1, EP2]);
    await startCard(0);
    const deckA = audioInstances[0];
    deckA.dispatchEvent(new window.Event('playing'));
    await flush();
    expect(audioInstances.length).toBe(2);
    const deckB = audioInstances[1];
    expect(deckB.src).toBe('https://example.com/ep2.mp3');
    return { deckA, deckB };
  }

  it('交代先が拒否されたら再発行し、それでも始まらなければ直前まで鳴っていた要素へ読み直して再生する', async () => {
    const { deckA, deckB } = await startAndPreload();
    // 交代先 (deckB) の play() は常に NotAllowedError で拒否される。
    deckB.playHook = () => 'NotAllowedError';

    await endDeck(deckA);
    expect(errors).toEqual([]);
    // 曲は飛ばされず EP2 のまま。フォールバックで deckA が
    // アクティブに戻り、EP2 を読み直して再生が始まっている。
    expect(el.querySelector('.player-title').textContent).toBe('エピソード2');
    expect(deckB.playCalls, '交代先は初回+再発行の2回試される').toBe(2);
    expect(deckB.src, '失敗した側は待機側として空に戻る').toBe('');
    expect(deckA.src).toBe('https://example.com/ep2.mp3');
    expect(deckA.playCalls, 'deckA は EP1 の開始とフォールバックの2回').toBe(2);
    expect(deckA.paused).toBe(false);

    // 実際に開始したことにする (ウォッチドッグが解除される)。
    deckA.dispatchEvent(new window.Event('playing'));
    await flush();
    // 終了の区切りでキューが送られ、診断が理由つきで残る。
    await endDeck(deckA);
    expect(errors).toEqual([]);
    expect(eventsOf('advance_swap', 'ep-2').length).toBe(1);
    expect(eventsOf('play_rejected_not_allowed', 'ep-2').length).toBe(2);
    expect(eventsOf('start_retry', 'ep-2').length).toBe(1);
    expect(eventsOf('start_fallback', 'ep-2').length).toBe(1);
    expect(eventsOf('start_failed', 'ep-2')).toEqual([]);
  });

  it('フォールバック先でも拒否されたら打ち止め、start_failed が残る', async () => {
    const { deckA, deckB } = await startAndPreload();
    deckB.playHook = () => 'NotAllowedError';
    // deckA も EP2 に対しては拒否される (EP1 の開始は通常どおり)。
    deckA.playHook = (a) => (a.src.includes('ep2') ? 'NotAllowedError' : null);

    await endDeck(deckA);
    expect(errors).toEqual([]);
    // 曲は飛ばされず EP2 のまま止まる (従来はこの状態のまま
    // フォアグラウンド復帰まで残った)。
    expect(el.querySelector('.player-title').textContent).toBe('エピソード2');
    expect(deckB.playCalls).toBe(2);
    expect(deckA.playCalls).toBe(2);
    expect(deckA.paused).toBe(true);

    // フォアグラウンド復帰の区切りでキューが送られる。
    document.dispatchEvent(new window.Event('visibilitychange'));
    await flush();
    expect(errors).toEqual([]);
    // 拒否は初回・再発行・フォールバックの3回分、理由つきで残る。
    expect(eventsOf('play_rejected_not_allowed', 'ep-2').length).toBe(3);
    expect(eventsOf('start_retry', 'ep-2').length).toBe(1);
    expect(eventsOf('start_fallback', 'ep-2').length).toBe(1);
    expect(eventsOf('start_failed', 'ep-2').length).toBe(1);
  });

  it('画面が見えていないときも交代を試し、拒否されたら直前まで鳴っていた要素へ読み直して再生する', async () => {
    const { deckA, deckB } = await startAndPreload();
    // 交代先は常に拒否される設定にしておく (背面での実測の再現)。
    deckB.playHook = () => 'NotAllowedError';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    try {
      await endDeck(deckA);
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    }
    expect(errors).toEqual([]);
    // 曲は飛ばされず EP2 のまま。背面でも交代が試され、拒否
    // されてフォールバックで deckA がアクティブに戻り、EP2 を
    // 読み直して再生が始まっている (前面での拒否時と同じ帰結)。
    expect(el.querySelector('.player-title').textContent).toBe('エピソード2');
    expect(deckB.playCalls, '交代先は初回+再発行の2回試される').toBe(2);
    expect(deckB.src, '失敗した側は待機側として空に戻る').toBe('');
    expect(deckA.src).toBe('https://example.com/ep2.mp3');
    expect(deckA.playCalls, 'deckA は EP1 の開始とフォールバックの2回').toBe(2);
    expect(deckA.paused).toBe(false);

    // 実際に開始したことにする (ウォッチドッグが解除される)。
    deckA.dispatchEvent(new window.Event('playing'));
    await flush();
    // 終了の区切りでキューが送られ、診断が理由つきで残る。
    await endDeck(deckA);
    expect(errors).toEqual([]);
    expect(eventsOf('advance_swap', 'ep-2').length).toBe(1);
    expect(eventsOf('play_rejected_not_allowed', 'ep-2').length).toBe(2);
    expect(eventsOf('start_retry', 'ep-2').length).toBe(1);
    expect(eventsOf('start_fallback', 'ep-2').length).toBe(1);
    expect(eventsOf('start_failed', 'ep-2')).toEqual([]);
  });

  it('画面が見えていないときでも、交代先が受け入れれば先読みのまま即座に始まる', async () => {
    const { deckA, deckB } = await startAndPreload();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    try {
      await endDeck(deckA);
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    }
    expect(errors).toEqual([]);
    // 曲は EP2。交代先がそのままアクティブになって再生が始まり、
    // deckA への読み直しは起きていない (deckA は待機側として
    // 空に戻り、play は EP1 の開始の1回だけ)。
    expect(el.querySelector('.player-title').textContent).toBe('エピソード2');
    expect(deckB.playCalls).toBe(1);
    expect(deckB.paused).toBe(false);
    expect(deckA.playCalls, 'deckA は EP1 の開始の1回だけ (読み直しなし)').toBe(1);
    expect(deckA.src, '旧要素は待機側として空に戻る').toBe('');

    // 実際に開始したことにする (ウォッチドッグが解除される)。
    deckB.dispatchEvent(new window.Event('playing'));
    await flush();
    // 終了の区切りでキューが送られ、遷移は advance_swap として
    // 残り、拒否・再発行・フォールバックの診断は出ない。
    await endDeck(deckB);
    expect(errors).toEqual([]);
    expect(eventsOf('advance_swap', 'ep-2').length).toBe(1);
    expect(eventsOf('play_rejected_not_allowed', 'ep-2')).toEqual([]);
    expect(eventsOf('start_retry', 'ep-2')).toEqual([]);
    expect(eventsOf('start_fallback', 'ep-2')).toEqual([]);
  });

  it('正常に開始した場合は、再発行もフォールバックも起きず、診断も残らない', async () => {
    await mountWith([EP1, EP2]);
    await startCard(0);
    const deckA = audioInstances[0];
    deckA.dispatchEvent(new window.Event('playing'));
    await flush();
    // 開始チェックの実行機会 ('canplay') を与えても何も起きない。
    deckA.dispatchEvent(new window.Event('canplay'));
    await flush();
    expect(errors).toEqual([]);
    expect(deckA.playCalls).toBe(1);
    // 終了の区切りでキューを送っても、開始系の診断は無い。
    await endDeck(deckA);
    expect(errors).toEqual([]);
    const startDiag = sentEvents().filter((e) => e.type.startsWith('start_') || e.type.startsWith('play_rejected'));
    expect(startDiag).toEqual([]);
  });
});

// 偽タイマーを入れる前に、本物の setTimeout を控えておく (ポンプ用)。
const realSetTimeout = globalThis.setTimeout;

describe("play() が解決しても 'playing' が来ないときの開始チェック", () => {
  // 終端チェックのタイマー (500ms) に相乗りする検知を、偽タイマーと
  // performance.now の操作で再現する (ストール検知のテストと同じ流儀)。
  async function mountFake(records) {
    const flushFake = async () => {
      for (let i = 0; i < 10; i += 1) {
        await vi.advanceTimersByTimeAsync(10);
        await new Promise((r) => realSetTimeout(r, 1));
        await nextTick();
      }
    };
    let seeded = false;
    const seeding = (async () => {
      const existing = await loadLocalArticles();
      if (existing.length) await deleteLocalArticles(existing.map((a) => a.id));
      await saveLocalFeeds([FEED]);
      await putLocalArticles(records.map((r) => ({ ...r })));
      seeded = true;
    })();
    for (let i = 0; i < 50 && !seeded; i += 1) await flushFake();
    await seeding;
    el = document.createElement('div');
    document.body.appendChild(el);
    app = createApp(App);
    app.config.errorHandler = (err) => { errors.push(err); };
    app.mount(el);
    for (let i = 0; i < 50 && el.querySelectorAll('.article-card').length < records.length; i += 1) {
      await flushFake();
    }
    expect(el.querySelectorAll('.article-card').length).toBe(records.length);
    return flushFake;
  }

  async function tick(flushFake, setNow) {
    setNow();
    await vi.advanceTimersByTimeAsync(500);
    await flushFake();
  }

  it('開始しないまま猶予を過ぎたら tick で再発行され、フォールバック先が無ければ打ち止める', async () => {
    vi.useFakeTimers();
    let nowVal = 0;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowVal);
    try {
      const flushFake = await mountFake([EP1, EP2]);
      el.querySelectorAll('.article-card')[0].querySelector('.play-btn').click();
      await flushFake();
      const deckA = audioInstances[0];
      expect(deckA.playCalls).toBe(1);
      // 'playing' を送らない = play() は解決したのに開始しない状態。
      // 猶予 (3秒) の内は再発行されない。
      await tick(flushFake, () => { nowVal = 2_500; });
      expect(deckA.playCalls).toBe(1);
      // 猶予を過ぎたら tick で再発行される。
      await tick(flushFake, () => { nowVal = 3_500; });
      expect(errors).toEqual([]);
      expect(deckA.playCalls).toBe(2);
      expect(el.querySelector('.player-title').textContent).toBe('エピソード1');
      // 再発行後も始まらなければ、フォールバック先 (直前まで
      // 鳴っていた要素) が無いため打ち止め、それ以上は試さない。
      await tick(flushFake, () => { nowVal = 9_000; });
      await tick(flushFake, () => { nowVal = 30_000; });
      expect(errors).toEqual([]);
      expect(deckA.playCalls).toBe(2);

      // 終了の区切りでキューが送られ、診断が残る。
      deckA.ended = true;
      deckA.paused = true;
      deckA.dispatchEvent(new window.Event('ended'));
      await flushFake();
      expect(errors).toEqual([]);
      expect(eventsOf('start_retry', 'ep-1').length).toBe(1);
      expect(eventsOf('start_failed', 'ep-1').length).toBe(1);
      expect(eventsOf('start_fallback', 'ep-1')).toEqual([]);
    } finally {
      nowSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('打ち止め後も、間隔を空けて開始を試し直し、始まれば止まる', async () => {
    vi.useFakeTimers();
    let nowVal = 0;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowVal);
    try {
      const flushFake = await mountFake([EP1, EP2]);
      el.querySelectorAll('.article-card')[0].querySelector('.play-btn').click();
      await flushFake();
      const deckA = audioInstances[0];
      expect(deckA.playCalls).toBe(1);
      // 'playing' が来ないまま、再発行→打ち止めまで進める
      // (フォールバック先は無い)。
      await tick(flushFake, () => { nowVal = 3_500; });
      expect(deckA.playCalls).toBe(2);
      await tick(flushFake, () => { nowVal = 9_000; });
      expect(deckA.playCalls).toBe(2);
      // 打ち止めから間隔 (20秒) が空くまでは試し直さない。
      await tick(flushFake, () => { nowVal = 20_000; });
      expect(deckA.playCalls).toBe(2);
      // 間隔が空いたら武装し直す (この tick ではまだ出さない)。
      await tick(flushFake, () => { nowVal = 30_000; });
      expect(deckA.playCalls).toBe(2);
      // 次の tick で再発行の猶予を過ぎ、play() が再び出る。
      await tick(flushFake, () => { nowVal = 34_000; });
      expect(errors).toEqual([]);
      expect(deckA.playCalls).toBe(3);
      // 今度は開始したことにする。位置を進めながら tick を
      // 回しても、それ以上は試さない (ストール検知に当たら
      // ないよう、再生位置は進めておく)。
      deckA.dispatchEvent(new window.Event('playing'));
      await flushFake();
      deckA.currentTime = 30;
      await tick(flushFake, () => { nowVal = 60_000; });
      deckA.currentTime = 90;
      await tick(flushFake, () => { nowVal = 120_000; });
      expect(errors).toEqual([]);
      expect(deckA.playCalls).toBe(3);

      // 終了の区切りでキューが送られ、診断が残る (再発行は
      // 打ち止め前と試し直しの2回分)。
      deckA.ended = true;
      deckA.paused = true;
      deckA.dispatchEvent(new window.Event('ended'));
      await flushFake();
      expect(errors).toEqual([]);
      expect(eventsOf('start_retry', 'ep-1').length).toBe(2);
      expect(eventsOf('start_failed', 'ep-1').length).toBe(1);
      expect(eventsOf('start_fallback', 'ep-1')).toEqual([]);
    } finally {
      nowSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('打ち止め後に本人が止めたら、試し直さない', async () => {
    vi.useFakeTimers();
    let nowVal = 0;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowVal);
    try {
      const flushFake = await mountFake([EP1, EP2]);
      el.querySelectorAll('.article-card')[0].querySelector('.play-btn').click();
      await flushFake();
      const deckA = audioInstances[0];
      await tick(flushFake, () => { nowVal = 3_500; });
      await tick(flushFake, () => { nowVal = 9_000; });
      expect(deckA.playCalls).toBe(2);
      // 本人がプレイヤーで止める (再生の意思を下ろす)。
      el.querySelector('.player-play').click();
      await flushFake();
      // 間隔を大きく過ぎても、試し直しは起きない。
      await tick(flushFake, () => { nowVal = 60_000; });
      await tick(flushFake, () => { nowVal = 120_000; });
      expect(errors).toEqual([]);
      expect(deckA.playCalls).toBe(2);
    } finally {
      nowSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
