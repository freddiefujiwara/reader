// WebMCP 書き込みツール (webmcpWriteTools.js) の単体テスト。
// API と画面側の処理はすべてモックで、通信は一切しない。
// 固定したい振る舞い:
// - オーナーのログイン中だけ動く (未ログイン・共有リンクは何もしない)。
// - リクエストの直前ごとに、ページのセッションが開始時と同じで、
//   端末に保存されたものと同じで、期限切れでないことを確かめる。
// - await の後にセッションが変わっていたら、結果を返さず画面にも反映しない。
// - 入力の検証・取り消せない操作の confirm・URL やトークンを返さないこと。
import { describe, it, expect, vi } from 'vitest';
import { buildReaderWriteTools, MARK_ALL_CONFIRM_THRESHOLD } from '../src/lib/webmcpWriteTools.js';

const OWNER = { token: 'owner-token', role: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' };
const SECRET_URL = 'https://user:pass@private.example/rss?token=feed-secret';
const YT_CHANNEL_URL = 'https://www.youtube.com/channel/UCabcdefghij1234567890';

function adminFeeds() {
  return [
    { id: 'f1', title: 'Tech', url: SECRET_URL, category: 'news', sortDirection: 'desc', syncDeletes: false, starMode: '', pastGuard: 'skip', pruneExempt: 'off' },
    { id: 'f2', title: 'YT', url: YT_CHANNEL_URL, category: 'music' },
    { id: 'f3', title: '', url: 'https://c.example/feed', category: 'news' },
  ];
}

const ARTICLES = [
  { id: 'a1', feedId: 'f1', title: 'one', isRead: false },
  { id: 'a2', feedId: 'f2', title: 'video', isRead: false, starred: false },
];

function setup(overrides = {}) {
  const env = {
    session: { ...OWNER },
    stored: { ...OWNER },
    now: Date.parse('2026-12-19T00:00:00.000Z'),
    loading: false,
    articles: ARTICLES.map((a) => ({ ...a })),
    feeds: adminFeeds(),
    starSettings: { mode: 'recent', count: 3, minSec: 90 },
  };
  const api = {
    listFeeds: vi.fn(async () => ({ ok: true, feeds: adminFeeds() })),
    saveFeed: vi.fn(async (_t, feed) => ({ ok: true, feed: { ...feed, id: feed.id || 'new-id', url: feed.url } })),
    deleteFeed: vi.fn(async () => ({ ok: true })),
    reorderFeeds: vi.fn(async () => ({ ok: true })),
    setStarSettings: vi.fn(async (_t, s) => ({ ok: true, star_settings: s })),
    revokeShareLink: vi.fn(async () => ({ ok: true })),
  };
  const screen = {
    setRead: vi.fn(async () => true),
    canStar: vi.fn((a) => a.feedId === 'f2'),
    setStar: vi.fn(async () => 'ok'),
    unreadInScope: vi.fn(() => 2),
    markAllRead: vi.fn(async () => true),
    feedsChanged: vi.fn(),
    starSettingsSaved: vi.fn(),
    shareRevoked: vi.fn(),
  };
  const deps = {
    getSession: () => env.session,
    loadStoredSession: () => env.stored,
    now: () => env.now,
    getSnapshot: () => ({ loading: env.loading, feeds: env.feeds, articles: env.articles }),
    getStarSettings: () => env.starSettings,
    api,
    fetchFeedXml: vi.fn(async () => '<rss><channel><title>Fetched title</title></channel></rss>'),
    screen,
    onUnauthorized: vi.fn(),
    ...overrides,
  };
  const list = buildReaderWriteTools(deps);
  const tools = Object.fromEntries(list.map((t) => [t.name, t]));
  const apiCalls = () => Object.values(api).reduce((n, fn) => n + fn.mock.calls.length, 0);
  return { env, api, screen, deps, list, tools, apiCalls };
}

// 全ツールを、それぞれ正しい入力で呼ぶ。
const VALID = {
  mark_article_read: { id: 'a1' },
  mark_all_read: {},
  star_article: { id: 'a2', starred: true },
  add_feed: { url: 'https://new.example/rss' },
  update_feed: { feed_id: 'f1', category: 'tech' },
  delete_feed: { feed_id: 'f1', confirm: true },
  move_feed: { feed_id: 'f3', position: 1 },
  update_star_settings: { mode: 'all' },
  revoke_share_link: { confirm: true },
};

describe('reader WebMCP write tools: shape', () => {
  it('9つの書き込みツールを持ち、取り消せないものは destructiveHint', () => {
    const { list } = setup();
    expect(list.map((t) => t.name)).toEqual(Object.keys(VALID));
    list.forEach((t) => {
      expect(t.annotations.readOnlyHint).toBe(false);
      expect(t.inputSchema.type).toBe('object');
    });
    const destructive = list.filter((t) => t.annotations.destructiveHint).map((t) => t.name);
    expect(destructive).toEqual(['delete_feed', 'revoke_share_link']);
    expect(list.find((t) => t.name === 'delete_feed').inputSchema.required).toContain('confirm');
    expect(list.find((t) => t.name === 'revoke_share_link').description).toMatch(/loses access/);
    expect(list.find((t) => t.name === 'star_article').description).toMatch(/home server/);
  });
});

describe('reader WebMCP write tools: sign-in', () => {
  it('未ログインでは何もしない', async () => {
    const { env, tools, screen, apiCalls } = setup();
    env.session = null;
    for (const [name, input] of Object.entries(VALID)) {
      expect((await tools[name].execute(input)).error).toMatch(/Not signed in/);
    }
    expect(apiCalls()).toBe(0);
    Object.values(screen).forEach((fn) => expect(fn).not.toHaveBeenCalled());
  });

  it('共有リンク (読み取り専用) では書き込まない', async () => {
    const { env, tools, screen, apiCalls } = setup();
    env.session = { token: 'share-token', role: 'readonly', expiresAt: null };
    env.stored = { ...env.session };
    for (const [name, input] of Object.entries(VALID)) {
      expect((await tools[name].execute(input)).error).toMatch(/read-only share link/);
    }
    expect(apiCalls()).toBe(0);
    Object.values(screen).forEach((fn) => expect(fn).not.toHaveBeenCalled());
  });

  it('端末の保存分が消えた・別のセッションに替わった・期限切れなら何もしない', async () => {
    const changes = [
      (env) => { env.stored = null; },
      (env) => { env.stored = { token: 'other-token', role: 'owner', expiresAt: null }; },
      (env) => { env.stored = { ...OWNER, expiresAt: '2026-12-18T00:00:00.000Z' }; },
    ];
    for (const change of changes) {
      const { env, tools, screen, apiCalls } = setup();
      change(env);
      for (const [name, input] of Object.entries(VALID)) {
        expect((await tools[name].execute(input)).error).toMatch(/sign-in changed or ended/);
      }
      expect(apiCalls()).toBe(0);
      Object.values(screen).forEach((fn) => expect(fn).not.toHaveBeenCalled());
    }
  });

  it('リクエストはページのセッションのトークンで送る', async () => {
    const { tools, api } = setup();
    await tools.revoke_share_link.execute({ confirm: true });
    expect(api.revokeShareLink).toHaveBeenCalledWith('owner-token');
  });
});

describe('reader WebMCP write tools: session changes during a request', () => {
  it('一覧の取得中にログインし直したら、保存のリクエストを送らない', async () => {
    for (const [name, input] of [['update_feed', VALID.update_feed], ['delete_feed', VALID.delete_feed], ['move_feed', VALID.move_feed]]) {
      const { env, tools, api, screen } = setup();
      api.listFeeds.mockImplementation(async () => {
        env.session = { ...OWNER }; // 同じトークンでも別のログイン
        return { ok: true, feeds: adminFeeds() };
      });
      expect((await tools[name].execute(input)).error).toMatch(/sign-in changed or ended/);
      expect(api.saveFeed).not.toHaveBeenCalled();
      expect(api.deleteFeed).not.toHaveBeenCalled();
      expect(api.reorderFeeds).not.toHaveBeenCalled();
      expect(screen.feedsChanged).not.toHaveBeenCalled();
    }
  });

  it('保存の応答を待つ間にログアウト・期限切れになったら、結果を返さず画面にも反映しない', async () => {
    const cases = [
      ['add_feed', 'saveFeed', 'feedsChanged'],
      ['update_feed', 'saveFeed', 'feedsChanged'],
      ['delete_feed', 'deleteFeed', 'feedsChanged'],
      ['move_feed', 'reorderFeeds', 'feedsChanged'],
      ['update_star_settings', 'setStarSettings', 'starSettingsSaved'],
      ['revoke_share_link', 'revokeShareLink', 'shareRevoked'],
    ];
    for (const [name, apiName, commit] of cases) {
      for (const end of [(env) => { env.session = null; }, (env) => { env.now = Date.parse('3000-01-01T00:00:00.000Z'); }]) {
        const { env, tools, api, screen } = setup();
        api[apiName].mockImplementation(async () => {
          end(env);
          return { ok: true, feed: { id: 'x' }, star_settings: { mode: 'all' } };
        });
        const out = await tools[name].execute(VALID[name]);
        expect(Object.keys(out)).toEqual(['error']);
        expect(out.error).toMatch(/sign-in changed or ended/);
        expect(screen[commit]).not.toHaveBeenCalled();
      }
    }
  });

  it('応答を待つ間に保存分が別の共有リンクに替わったら、失敗も結果も返さない', async () => {
    const { env, tools, api, deps } = setup();
    api.saveFeed.mockImplementation(async () => {
      env.stored = { token: 'share-token', role: 'readonly', expiresAt: null };
      throw new Error('unauthorized');
    });
    expect((await tools.update_feed.execute(VALID.update_feed)).error).toMatch(/sign-in changed or ended/);
    // 新しいログインを失効扱いにしない。
    expect(deps.onUnauthorized).not.toHaveBeenCalled();
  });

  it('既読化・すべて既読: ローカル保存の間にログアウトしたら結果を返さない', async () => {
    const { env, tools, screen } = setup();
    screen.setRead.mockImplementation(async () => { env.session = null; return true; });
    expect((await tools.mark_article_read.execute({ id: 'a1' })).error).toMatch(/sign-in changed or ended/);
    screen.markAllRead.mockImplementation(async () => { env.session = null; return true; });
    env.session = { ...OWNER };
    expect((await tools.mark_all_read.execute({})).error).toMatch(/sign-in changed or ended/);
  });

  it('スター: 画面の処理へ isCurrent を渡し、session_changed をエラーにする', async () => {
    const { env, tools, screen } = setup();
    screen.setStar.mockImplementation(async (_a, _on, { isCurrent }) => {
      expect(isCurrent()).toBe(true);
      env.stored = null;
      expect(isCurrent()).toBe(false);
      return 'session_changed';
    });
    expect((await tools.star_article.execute({ id: 'a2', starred: true })).error).toMatch(/sign-in changed or ended/);
  });

  it('追加: フィード取得中にログインし直したら保存しない', async () => {
    const { env, tools, api, deps } = setup();
    deps.fetchFeedXml.mockImplementation(async () => { env.session = { ...OWNER }; return '<rss><channel><title>T</title></channel></rss>'; });
    expect((await tools.add_feed.execute({ url: 'https://new.example/rss' })).error).toMatch(/sign-in changed or ended/);
    expect(api.saveFeed).not.toHaveBeenCalled();
  });
});

describe('reader WebMCP write tools: each tool', () => {
  it('mark_article_read: 画面の既読処理を呼ぶ', async () => {
    const { env, tools, screen } = setup();
    expect(await tools.mark_article_read.execute({ id: ' a1 ' })).toEqual({ ok: true, id: 'a1', is_read: true });
    expect(screen.setRead).toHaveBeenLastCalledWith(env.articles[0], true);
    expect(await tools.mark_article_read.execute({ id: 'a1', read: false })).toEqual({ ok: true, id: 'a1', is_read: false });
    expect((await tools.mark_article_read.execute({})).error).toMatch(/id is required/);
    expect((await tools.mark_article_read.execute({ id: 'a1', read: 'yes' })).error).toMatch(/true or false/);
    expect((await tools.mark_article_read.execute({ id: 'nope' })).error).toMatch(/No article/);
    screen.setRead.mockResolvedValueOnce(false);
    expect((await tools.mark_article_read.execute({ id: 'a1' })).error).toMatch(/Could not save/);
    env.loading = true;
    env.articles = [];
    expect((await tools.mark_article_read.execute({ id: 'a1' })).error).toMatch(/loading/);
  });

  it('mark_all_read: 範囲を検証し、多いときは confirm を求める', async () => {
    const { tools, screen } = setup();
    expect(await tools.mark_all_read.execute({ feed_id: 'f1', category: 'ignored' })).toEqual({ ok: true, marked: 2, feed_id: 'f1' });
    expect(screen.markAllRead).toHaveBeenLastCalledWith({ feedId: 'f1', category: '' });
    expect(await tools.mark_all_read.execute({ category: 'news' })).toEqual({ ok: true, marked: 2, category: 'news' });
    expect((await tools.mark_all_read.execute({ feed_id: 'zz' })).error).toMatch(/No feed/);
    expect((await tools.mark_all_read.execute({ category: 'zz' })).error).toMatch(/No category/);
    screen.unreadInScope.mockReturnValue(0);
    expect(await tools.mark_all_read.execute({})).toEqual({ ok: true, marked: 0 });
    screen.unreadInScope.mockReturnValue(MARK_ALL_CONFIRM_THRESHOLD);
    const calls = screen.markAllRead.mock.calls.length;
    expect((await tools.mark_all_read.execute({})).error).toMatch(/confirm: true/);
    expect(screen.markAllRead.mock.calls.length).toBe(calls);
    expect(await tools.mark_all_read.execute({ confirm: true })).toEqual({ ok: true, marked: MARK_ALL_CONFIRM_THRESHOLD });
  });

  it('star_article: YouTube の記事だけ、画面のスター処理で付け外しする', async () => {
    const { tools, screen } = setup();
    expect(await tools.star_article.execute({ id: 'a2', starred: true })).toEqual({ ok: true, id: 'a2', starred: true });
    expect(screen.setStar.mock.calls[0][1]).toBe(true);
    expect((await tools.star_article.execute({ id: 'a1', starred: true })).error).toMatch(/Only articles of YouTube feeds/);
    expect((await tools.star_article.execute({ id: 'a2' })).error).toMatch(/starred must be/);
    screen.setStar.mockResolvedValueOnce('failed');
    expect((await tools.star_article.execute({ id: 'a2', starred: false })).error).toMatch(/Could not save the star/);
    screen.setStar.mockResolvedValueOnce('expired');
    expect((await tools.star_article.execute({ id: 'a2', starred: false })).error).toMatch(/expired/);
  });

  it('add_feed: 画面と同じくタイトルを取得して保存し、URL は返さない', async () => {
    const { tools, api, screen, deps } = setup();
    const out = await tools.add_feed.execute({ url: ` ${SECRET_URL} `, category: ' news ' });
    expect(out.ok).toBe(true);
    expect(out.feed).toEqual({ id: 'new-id', title: 'Fetched title', category: 'news' });
    expect(JSON.stringify(out)).not.toMatch(/feed-secret|pass@|private\.example/);
    expect(deps.fetchFeedXml).toHaveBeenCalledWith(SECRET_URL);
    const payload = api.saveFeed.mock.calls[0][1];
    expect(payload).toMatchObject({ title: 'Fetched title', url: SECRET_URL, category: 'news', pastGuard: 'skip', pruneExempt: 'off' });
    expect(payload.id).toBeUndefined();
    expect(screen.feedsChanged).toHaveBeenCalledWith({});

    // YouTube のチャンネルは取得せずタイトル '' で保存する (画面と同じ)。
    deps.fetchFeedXml.mockClear();
    api.saveFeed.mockResolvedValueOnce({ ok: true });
    const yt = await tools.add_feed.execute({ url: YT_CHANNEL_URL });
    expect(deps.fetchFeedXml).not.toHaveBeenCalled();
    expect(api.saveFeed.mock.calls[1][1]).toMatchObject({ title: '', pastGuard: 'read', pruneExempt: 'on' });
    expect(yt.feed.id).toBeNull();
  });

  it('add_feed: 入力と取得の失敗', async () => {
    const { tools, api, deps } = setup();
    expect((await tools.add_feed.execute({})).error).toMatch(/url is required/);
    expect((await tools.add_feed.execute({ url: 'http://plain.example/rss' })).error).toMatch(/https/);
    expect((await tools.add_feed.execute({ url: 'not a url' })).error).toMatch(/URL/);
    expect((await tools.add_feed.execute({ url: 'https://a.example/rss', category: 'x'.repeat(101) })).error).toMatch(/category/);
    deps.fetchFeedXml.mockRejectedValueOnce(new Error(`failed for ${SECRET_URL}`));
    const failed = await tools.add_feed.execute({ url: SECRET_URL });
    expect(failed.error).toMatch(/Could not fetch the feed/);
    expect(failed.error).not.toMatch(/secret/);
    deps.fetchFeedXml.mockResolvedValueOnce('<rss><channel></channel></rss>');
    expect((await tools.add_feed.execute({ url: 'https://a.example/rss' })).error).toMatch(/タイトル/);
    expect(api.saveFeed).not.toHaveBeenCalled();
    deps.fetchFeedXml.mockResolvedValueOnce('<rss><channel><title>T</title></channel></rss>');
    api.saveFeed.mockRejectedValueOnce(Object.assign(new Error('invalid'), { serverMessage: '既に登録されています。' }));
    expect((await tools.add_feed.execute({ url: 'https://a.example/rss' })).error).toBe('Could not add the feed: 既に登録されています。');
  });

  it('update_feed: 指定した項目だけを画面の編集と同じ形で保存する', async () => {
    const { tools, api, screen } = setup();
    const out = await tools.update_feed.execute({ feed_id: 'f1', category: ' tech ', sort_direction: 'asc', star_mode: 'recent', star_count: 5, prune_exempt: true });
    expect(out.ok).toBe(true);
    expect(out.feed).toMatchObject({ id: 'f1', title: 'Tech', category: 'tech', sort_direction: 'asc', star_mode: 'recent', star_count: 5, prune_exempt: true });
    expect(JSON.stringify(out)).not.toMatch(/feed-secret|private\.example/);
    const payload = api.saveFeed.mock.calls[0][1];
    expect(payload).toMatchObject({ id: 'f1', title: 'Tech', url: SECRET_URL, category: 'tech', sortDirection: 'asc', starMode: 'recent', starCount: 5, pruneExempt: 'on' });
    expect(screen.feedsChanged).toHaveBeenCalledWith({ saved: payload });

    // 変更なしは保存しない (画面の保存ボタンと同じ)。
    const same = await tools.update_feed.execute({ feed_id: 'f1', category: 'news' });
    expect(same).toMatchObject({ ok: true, unchanged: true });
    expect(api.saveFeed).toHaveBeenCalledTimes(1);
  });

  it('update_feed: 入力の検証', async () => {
    const { tools, api } = setup();
    const bad = [
      [{}, /feed_id is required/],
      [{ feed_id: 'f1' }, /at least one field/],
      [{ feed_id: 'f1', sort_direction: 'up' }, /sort_direction/],
      [{ feed_id: 'f1', sync_deletes: 'on' }, /sync_deletes/],
      [{ feed_id: 'f1', star_mode: 'some' }, /star_mode/],
      [{ feed_id: 'f1', star_count: 0 }, /star_count/],
      [{ feed_id: 'f1', star_count: 1.5 }, /star_count/],
      [{ feed_id: 'f1', star_min_sec: 9999 }, /star_min_sec/],
      [{ feed_id: 'f1', past_guard: 'maybe' }, /past_guard/],
      [{ feed_id: 'f1', prune_exempt: 'on' }, /prune_exempt/],
      [{ feed_id: 'f1', title: 3 }, /title/],
      [{ feed_id: 'f1', category: 'x'.repeat(101) }, /category/],
    ];
    for (const [input, pattern] of bad) expect((await tools.update_feed.execute(input)).error).toMatch(pattern);
    expect(api.listFeeds).not.toHaveBeenCalled();
    expect((await tools.update_feed.execute({ feed_id: 'zz', category: 'x' })).error).toMatch(/No feed/);
    expect(api.saveFeed).not.toHaveBeenCalled();
  });

  it('delete_feed: confirm を求め、YouTube チャンネルは消さない', async () => {
    const { tools, api, screen } = setup();
    expect((await tools.delete_feed.execute({ feed_id: 'f1' })).error).toMatch(/confirm: true/);
    expect(api.listFeeds).not.toHaveBeenCalled();
    expect((await tools.delete_feed.execute({ feed_id: 'f2', confirm: true })).error).toMatch(/Unsubscribe on YouTube/);
    expect((await tools.delete_feed.execute({ feed_id: 'zz', confirm: true })).error).toMatch(/No feed/);
    expect(api.deleteFeed).not.toHaveBeenCalled();
    const out = await tools.delete_feed.execute({ feed_id: 'f1', confirm: true });
    expect(out).toEqual({ ok: true, deleted: { id: 'f1', title: 'Tech', category: 'news' } });
    expect(api.deleteFeed).toHaveBeenCalledWith('owner-token', 'f1');
    expect(screen.feedsChanged).toHaveBeenCalledWith({ deletedId: 'f1' });
    // 既に消えていたら、画面と同じく一覧からも落とす。
    api.deleteFeed.mockRejectedValueOnce(new Error('not_found'));
    expect((await tools.delete_feed.execute({ feed_id: 'f3', confirm: true })).error).toMatch(/already deleted/);
    expect(screen.feedsChanged).toHaveBeenLastCalledWith({ deletedId: 'f3' });
  });

  it('move_feed: 並び順を送る', async () => {
    const { tools, api, screen } = setup();
    expect(await tools.move_feed.execute({ feed_id: 'f3', position: 1 })).toEqual({ ok: true, feed_id: 'f3', position: 1 });
    expect(api.reorderFeeds).toHaveBeenCalledWith('owner-token', ['f3', 'f1', 'f2']);
    expect(screen.feedsChanged).toHaveBeenCalledTimes(1);
    expect(await tools.move_feed.execute({ feed_id: 'f1', position: 99 })).toEqual({ ok: true, feed_id: 'f1', position: 3 });
    expect(api.reorderFeeds).toHaveBeenLastCalledWith('owner-token', ['f2', 'f3', 'f1']);
    expect(await tools.move_feed.execute({ feed_id: 'f1', position: 1 })).toMatchObject({ unchanged: true });
    expect((await tools.move_feed.execute({ feed_id: 'f1', position: 0 })).error).toMatch(/position/);
    expect((await tools.move_feed.execute({ feed_id: 'zz', position: 1 })).error).toMatch(/No feed/);
    expect(api.reorderFeeds).toHaveBeenCalledTimes(2);
  });

  it('update_star_settings: 指定した項目だけを変えて保存する', async () => {
    const { tools, api, screen } = setup();
    expect(await tools.update_star_settings.execute({ count: 5 })).toEqual({ ok: true, star_settings: { mode: 'recent', count: 5, min_sec: 90 } });
    expect(api.setStarSettings).toHaveBeenCalledWith('owner-token', { mode: 'recent', count: 5, minSec: 90 });
    expect(screen.starSettingsSaved).toHaveBeenCalledWith({ mode: 'recent', count: 5, minSec: 90 });
    expect((await tools.update_star_settings.execute({})).error).toMatch(/at least one/);
    expect((await tools.update_star_settings.execute({ mode: 'some' })).error).toMatch(/mode/);
    expect((await tools.update_star_settings.execute({ count: 21 })).error).toMatch(/count/);
    expect((await tools.update_star_settings.execute({ min_sec: -1 })).error).toMatch(/min_sec/);
    expect(api.setStarSettings).toHaveBeenCalledTimes(1);
  });

  it('revoke_share_link: confirm を求め、共有リンクは返さない', async () => {
    const { tools, api, screen } = setup();
    expect((await tools.revoke_share_link.execute({})).error).toMatch(/confirm: true/);
    expect(api.revokeShareLink).not.toHaveBeenCalled();
    expect(await tools.revoke_share_link.execute({ confirm: true })).toEqual({ ok: true, share_link_active: false });
    expect(screen.shareRevoked).toHaveBeenCalled();
  });

  it('API の失敗は固定のコードだけを返し、失効は画面の共通処理へ回す', async () => {
    const { tools, api, deps } = setup();
    api.revokeShareLink.mockRejectedValueOnce(new Error('https://script.google.com/macros/s/secret/exec failed'));
    expect((await tools.revoke_share_link.execute({ confirm: true })).error).toBe('Could not revoke the share link (network_error).');
    api.revokeShareLink.mockRejectedValueOnce(new Error('HTTP 500'));
    expect((await tools.revoke_share_link.execute({ confirm: true })).error).toBe('Could not revoke the share link (HTTP 500).');
    api.revokeShareLink.mockRejectedValueOnce(new Error('forbidden'));
    expect((await tools.revoke_share_link.execute({ confirm: true })).error).toMatch(/read-only/);
    const unauthorized = new Error('unauthorized');
    api.revokeShareLink.mockRejectedValueOnce(unauthorized);
    expect((await tools.revoke_share_link.execute({ confirm: true })).error).toMatch(/expired/);
    expect(deps.onUnauthorized).toHaveBeenCalledWith(unauthorized);
  });
});
