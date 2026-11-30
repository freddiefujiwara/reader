// アプリ更新後のプレイヤー復元 (resumeAfterUpdate) の
// コンポーネントテスト。API と取得経路と versionCheck だけを
// モックし、記事は IndexedDB (fake-indexeddb) へ種まきして
// 実際の App をマウントする。
// 固定したい振る舞い:
// - 「更新」を押したとき、プレイヤーで開いているエピソードと
//   再生位置が復元レコードに書かれる (通常の位置保存もされる)。
//   プレイヤーが空ならレコードは書かれない。
// - 起動時にレコードがあれば、そのエピソードが保存位置のまま
//   一時停止でプレイヤーに戻る (自動再生はしない)。位置は
//   レコードが正で、DB の play_pos より優先される。
// - 復元はローカルデータが読めた時点で、サーバー取得 (背景
//   更新) の完了を待たずに行われる。
// - レコードの wasPlaying が true のときだけ、復元後の再生
//   ボタンに明滅 (play-invite) が付き、再生が始まると外れる。
//   false (一時停止で更新) では付かない。
// - レコードは一度きりで消費される。エピソードが端末内に
//   無ければ、レコードだけ消えて通常起動する。
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, nextTick } from 'vue';
import { flushUntil } from './helpers/flush.js';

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

const rec = (id, title, published_at, audio_url, play_pos = 0) => ({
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
  play_pos,
  is_read: false,
  read_at: '',
});
const EP1 = rec('ep-1', 'エピソード1', '2026-11-14T00:00:00.000Z', 'https://example.com/ep1.mp3');
const EP2 = rec('ep-2', 'エピソード2', '2026-11-13T00:00:00.000Z', 'https://example.com/ep2.mp3');

const RECORD_KEY = 'reader:resume-after-update:v1';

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

vi.mock('../src/lib/versionCheck.js', () => ({
  detectNewVersion: vi.fn(async () => false),
  buildReloadUrl: vi.fn(() => '/reader/?v=1'),
}));

import App from '../src/App.vue';
import { listArticles } from '../src/lib/api.js';
import { buildReloadUrl, detectNewVersion } from '../src/lib/versionCheck.js';
import { loadLocalArticles, saveLocalFeeds, putLocalArticles, deleteLocalArticles } from '../src/lib/localDb.js';

// jsdom の HTMLMediaElement は再生を実装しないため、App が使う
// 面だけを持つスタブにする (appPlayer と同じ)。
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
  }

  play() {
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

const flush = async () => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

async function seed(records = [{ ...EP1 }, { ...EP2 }]) {
  await saveLocalFeeds([FEED]);
  await putLocalArticles(records);
}

async function mountApp() {
  el = document.createElement('div');
  document.body.appendChild(el);
  app = createApp(App);
  app.config.errorHandler = (err) => { errors.push(err); };
  app.mount(el);
  await flush();
}

const deckWithSrc = (src) => audioInstances.find((a) => a.src === src);

async function clickUpdateButton() {
  await flushUntil(() => el.querySelector('.update-bar'));
  const bar = el.querySelector('.update-bar');
  const btn = [...bar.querySelectorAll('button')].find((b) => b.textContent.trim() === '更新');
  expect(btn, 'バーに更新ボタンがある').toBeTruthy();
  btn.click();
  await flush();
}

beforeEach(async () => {
  errors = [];
  audioInstances.length = 0;
  document.body.innerHTML = '';
  const rows = await loadLocalArticles();
  await deleteLocalArticles(rows.map((r) => r.id));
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

describe('更新時の復元レコード', () => {
  it('再生中に「更新」を押すと、エピソードと位置がレコードに書かれ、通常の位置保存もされる', async () => {
    detectNewVersion.mockResolvedValue(true);
    await seed();
    await mountApp();
    const card = el.querySelectorAll('.article-card')[0];
    card.querySelector('.play-btn').click();
    await flush();
    const audio = deckWithSrc('https://example.com/ep1.mp3');
    expect(audio, 'EP1 が要素に載る').toBeTruthy();
    expect(audio.paused).toBe(false);
    audio.duration = 1800;
    audio.dispatchEvent(new window.Event('loadedmetadata'));
    await flush();
    audio.currentTime = 900;

    await clickUpdateButton();

    expect(buildReloadUrl).toHaveBeenCalled();
    const raw = localStorage.getItem(RECORD_KEY);
    expect(raw, '復元レコードが書かれる').toBeTruthy();
    const record = JSON.parse(raw);
    expect(record.episodeId).toBe('ep-1');
    expect(record.position).toBe(900);
    expect(record.wasPlaying).toBe(true);
    expect(Number.isFinite(record.savedAt)).toBe(true);
    // 通常の再生位置保存 (DB の play_pos) も行われている。
    const saved = (await loadLocalArticles()).find((r) => r.id === 'ep-1');
    expect(saved.play_pos).toBe(900);
    expect(errors).toEqual([]);
  });

  it('プレイヤーが空で「更新」を押してもレコードは書かれない', async () => {
    detectNewVersion.mockResolvedValue(true);
    await seed();
    await mountApp();

    await clickUpdateButton();

    expect(buildReloadUrl).toHaveBeenCalled();
    expect(localStorage.getItem(RECORD_KEY)).toBeNull();
    expect(errors).toEqual([]);
  });
});

describe('起動時の復元', () => {
  it('レコードがあれば、エピソードがレコードの位置で一時停止のまま復元され、自動再生しない', async () => {
    // DB 側の play_pos はレコードと違う値にしておき、復元位置が
    // レコード優先であることを確かめる。
    await seed([{ ...EP1 }, { ...EP2, play_pos: 999 }]);
    localStorage.setItem(
      RECORD_KEY,
      JSON.stringify({ episodeId: 'ep-2', position: 300, wasPlaying: true, savedAt: Date.now() })
    );
    await mountApp();

    const bar = el.querySelector('.player-bar');
    expect(bar, 'プレイヤーバーが出る').toBeTruthy();
    expect(bar.querySelector('.player-title').textContent).toBe('エピソード2');
    const audio = deckWithSrc('https://example.com/ep2.mp3');
    expect(audio, 'EP2 が要素に載る').toBeTruthy();
    // 自動再生はしない: どの要素も再生状態になっていない。
    expect(audioInstances.every((a) => a.paused), '自動再生しない').toBe(true);

    audio.duration = 1800;
    audio.dispatchEvent(new window.Event('loadedmetadata'));
    audio.dispatchEvent(new window.Event('canplay'));
    await flush();
    // 位置はレコードの 300 (DB の 999 ではない)。
    expect(audio.currentTime).toBe(300);
    // 一時停止状態の表示 (再生ボタンは「再生」)。
    expect(bar.querySelector('.player-play').getAttribute('aria-label')).toBe('再生');
    // wasPlaying=true なので、ボタンに明滅 (play-invite) が付く。
    expect(bar.querySelector('.player-play').classList.contains('play-invite')).toBe(true);
    // レコードは消費されて消えている。
    expect(localStorage.getItem(RECORD_KEY)).toBeNull();
    expect(errors).toEqual([]);
  });

  it('wasPlaying=false の復元では、再生ボタンに明滅は付かない', async () => {
    await seed();
    localStorage.setItem(
      RECORD_KEY,
      JSON.stringify({ episodeId: 'ep-1', position: 300, wasPlaying: false, savedAt: Date.now() })
    );
    await mountApp();

    const bar = el.querySelector('.player-bar');
    expect(bar, 'プレイヤーバーが出る').toBeTruthy();
    expect(bar.querySelector('.player-title').textContent).toBe('エピソード1');
    expect(bar.querySelector('.player-play').classList.contains('play-invite')).toBe(false);
    expect(errors).toEqual([]);
  });

  it('明滅は、再生が始まると外れる', async () => {
    await seed();
    localStorage.setItem(
      RECORD_KEY,
      JSON.stringify({ episodeId: 'ep-1', position: 300, wasPlaying: true, savedAt: Date.now() })
    );
    await mountApp();

    const bar = el.querySelector('.player-bar');
    const playButton = bar.querySelector('.player-play');
    expect(playButton.classList.contains('play-invite')).toBe(true);
    const audio = deckWithSrc('https://example.com/ep1.mp3');
    audio.duration = 1800;
    audio.dispatchEvent(new window.Event('loadedmetadata'));
    await flush();

    playButton.click();
    await flush();

    expect(audio.paused, '再生が始まる').toBe(false);
    expect(playButton.classList.contains('play-invite')).toBe(false);
    expect(errors).toEqual([]);
  });

  it('サーバー取得が終わっていなくても、ローカルデータだけで復元される', async () => {
    await seed();
    localStorage.setItem(
      RECORD_KEY,
      JSON.stringify({ episodeId: 'ep-1', position: 300, wasPlaying: true, savedAt: Date.now() })
    );
    // 背景更新の一覧取得が返らない状態にする。この間も初期化は
    // 完了しないが、復元はローカルだけで先に済んでいるはず。
    let resolveList = null;
    listArticles.mockImplementationOnce(
      () => new Promise((resolve) => { resolveList = resolve; })
    );
    await mountApp();
    await flushUntil(() => el.querySelector('.player-bar'));

    expect(resolveList, '一覧取得は開始されている').toBeTruthy();
    const bar = el.querySelector('.player-bar');
    expect(bar.querySelector('.player-title').textContent).toBe('エピソード1');
    const audio = deckWithSrc('https://example.com/ep1.mp3');
    expect(audio, 'EP1 が要素に載る').toBeTruthy();
    expect(audioInstances.every((a) => a.paused), '自動再生しない').toBe(true);
    // レコードはこの時点で消費されている (取得完了後の再試行はしない)。
    expect(localStorage.getItem(RECORD_KEY)).toBeNull();
    expect(errors).toEqual([]);
    // ぶら下がった取得を終わらせてから片付ける。
    resolveList({ ok: true, feeds: [FEED], articles: [] });
    await flush();
  });

  it('レコードが無ければプレイヤーは出ない', async () => {
    await seed();
    await mountApp();
    expect(el.querySelector('.player-bar')).toBeNull();
    expect(errors).toEqual([]);
  });

  it('レコードのエピソードが端末内に無ければ、レコードだけ消えて通常起動する', async () => {
    await seed();
    localStorage.setItem(
      RECORD_KEY,
      JSON.stringify({ episodeId: 'missing-ep', position: 120, wasPlaying: true, savedAt: Date.now() })
    );
    await mountApp();
    expect(el.querySelectorAll('.article-card').length, '記事カードは通常どおり出る').toBe(2);
    expect(el.querySelector('.player-bar')).toBeNull();
    expect(localStorage.getItem(RECORD_KEY)).toBeNull();
    expect(errors).toEqual([]);
  });
});
