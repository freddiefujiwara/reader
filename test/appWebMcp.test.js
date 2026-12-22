// WebMCP: App が起動時に読み取りツールと書き込みツールを登録し、
// アンマウントで解除することを固定する。ハーネスは appReadonly と同じ。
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
  getFetchProxyToken: vi.fn(async () => ({ ok: true, token: '' })),
  issueShareLink: vi.fn(async () => ({ ok: true, token: 'dummy-share-token', expiresAt: '2026-12-16T05:47:00.000Z' })),
  revokeShareLink: vi.fn(async () => ({ ok: true })),
  logEvents: vi.fn(async () => ({ ok: true, saved: 0 })),
  reorderFeeds: vi.fn(async () => ({ ok: true })),
  saveFeed: vi.fn(async () => ({ ok: true })),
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
import { saveLocalFeeds, putLocalArticles, loadLocalArticles } from '../src/lib/localDb.js';
import { setStar, saveFeed, deleteFeed, reorderFeeds, revokeShareLink } from '../src/lib/api.js';

// https://www.youtube.com/channel/UCabcdefghij1234567890 のハッシュID。
const YT_FEED = {
  id: '3995346beb8a4c3f',
  title: 'YTチャンネル',
  url: 'https://www.youtube.com/channel/UCabcdefghij1234567890',
  category: '音楽',
  lastStatus: '200',
  lastError: '',
  lastFetchedAt: '2026-11-15T01:00:00.000Z',
  unreadCount: 1,
};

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
  it('起動時に読み取りと書き込みのツールを登録し、画面の記事を返し、アンマウントで解除する', async () => {
    serverFeeds = [{ ...FEED_A }, { ...FEED_B }];
    await saveLocalFeeds([{ ...FEED_A }, { ...FEED_B }]);
    await putLocalArticles([rec('art-a', FEED_A.id, '記事A'), rec('art-b', FEED_B.id, '記事B')]);
    el = document.createElement('div');
    document.body.appendChild(el);
    app = createApp(App);
    app.mount(el);
    expect(registered.map((r) => r.tool.name)).toEqual([
      'list_feeds', 'list_articles', 'get_article',
      'mark_article_read', 'mark_all_read', 'star_article', 'add_feed', 'update_feed',
      'delete_feed', 'move_feed', 'update_star_settings', 'revoke_share_link',
    ]);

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

describe('WebMCP 書き込みツール (App)', () => {
  async function mountWith(sessionRole) {
    localStorage.setItem(
      'reader:session:v1',
      JSON.stringify({ token: `tok-${sessionRole}`, role: sessionRole, expiresAt: null })
    );
    serverFeeds = [{ ...FEED_A }, { ...YT_FEED }];
    await saveLocalFeeds([{ ...FEED_A }, { ...YT_FEED }]);
    await putLocalArticles([rec('art-a', FEED_A.id, '記事A'), rec('art-yt', YT_FEED.id, '動画')]);
    el = document.createElement('div');
    document.body.appendChild(el);
    app = createApp(App);
    app.mount(el);
    await flushUntil(async () => {
      const out = await toolByName('list_articles').execute({});
      return out.articles && out.articles.length === 2;
    });
  }

  it('共有リンク (読み取り専用) のセッションでは書き込まない', async () => {
    await mountWith('readonly');
    for (const [name, input] of [
      ['mark_article_read', { id: 'art-a' }],
      ['star_article', { id: 'art-yt', starred: true }],
      ['delete_feed', { feed_id: FEED_A.id, confirm: true }],
      ['revoke_share_link', { confirm: true }],
    ]) {
      expect((await toolByName(name).execute(input)).error).toMatch(/read-only share link/);
    }
    expect(setStar).not.toHaveBeenCalled();
    expect(deleteFeed).not.toHaveBeenCalled();
    expect(revokeShareLink).not.toHaveBeenCalled();
    const stored = await loadLocalArticles();
    expect(stored.find((a) => a.id === 'art-a').is_read).toBe(false);
  });

  it('オーナーのセッションでは画面と同じ既読化・スターをする', async () => {
    await mountWith('owner');
    expect(await toolByName('mark_article_read').execute({ id: 'art-a' })).toEqual({ ok: true, id: 'art-a', is_read: true });
    const listed = await toolByName('list_articles').execute({ unread_only: true });
    expect(listed.articles.map((a) => a.id)).toEqual(['art-yt']);
    const stored = await loadLocalArticles();
    expect(stored.find((a) => a.id === 'art-a').is_read).toBe(true);

    expect(await toolByName('star_article').execute({ id: 'art-yt', starred: true })).toEqual({ ok: true, id: 'art-yt', starred: true });
    expect(setStar).toHaveBeenCalledWith('tok-owner', 'art-yt', true);
    expect((await toolByName('star_article').execute({ id: 'art-a', starred: true })).error).toMatch(/YouTube/);
  });

  it('スターの保存中にログアウトしたら、結果を返さず画面のスターも元に戻す', async () => {
    await mountWith('owner');
    setStar.mockImplementationOnce(async () => {
      localStorage.removeItem('reader:session:v1');
      return { ok: true };
    });
    const out = await toolByName('star_article').execute({ id: 'art-yt', starred: true });
    expect(out.error).toMatch(/sign-in changed or ended/);

    // ローカル保存の間 (set_star を送る前) に保存分が別のセッションに
    // 替わったら、送らずに画面のスターを元へ戻す。
    localStorage.setItem('reader:session:v1', JSON.stringify({ token: 'tok-owner', role: 'owner', expiresAt: null }));
    setStar.mockClear();
    const starredBefore = (await toolByName('list_articles').execute({ starred_only: true })).articles.map((a) => a.id);
    const db = await import('../src/lib/localDb.js');
    const spy = vi.spyOn(db, 'setLocalArticleStar').mockImplementationOnce(async () => {
      localStorage.setItem('reader:session:v1', JSON.stringify({ token: 'tok-other', role: 'owner', expiresAt: null }));
    });
    const second = await toolByName('star_article').execute({ id: 'art-yt', starred: !starredBefore.includes('art-yt') });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(second.error).toMatch(/sign-in changed or ended/);
    expect(setStar).not.toHaveBeenCalled();
    const after = await toolByName('list_articles').execute({ starred_only: true });
    expect(after.articles.map((a) => a.id)).toEqual(starredBefore);
  });

  it('スターの失敗応答を待つ間に別のセッションに替わっても、新しいセッションを失効させない', async () => {
    await mountWith('owner');
    const other = JSON.stringify({ token: 'tok-other', role: 'owner', expiresAt: null });
    setStar.mockImplementationOnce(async () => {
      localStorage.setItem('reader:session:v1', other);
      throw new Error('unauthorized');
    });
    const out = await toolByName('star_article').execute({ id: 'art-yt', starred: true });
    expect(out.error).toMatch(/sign-in changed or ended/);
    expect(localStorage.getItem('reader:session:v1')).toBe(other);
    const after = await toolByName('list_articles').execute({ starred_only: true });
    expect(after.articles.map((a) => a.id)).toEqual([]);
  });

  it('管理画面の書き込みはオーナーのトークンで送る', async () => {
    await mountWith('owner');
    serverFeeds = [{ ...FEED_A }, { ...FEED_B }, { ...YT_FEED }];
    expect(await toolByName('move_feed').execute({ feed_id: YT_FEED.id, position: 1 })).toEqual({ ok: true, feed_id: YT_FEED.id, position: 1 });
    expect(reorderFeeds).toHaveBeenCalledWith('tok-owner', [YT_FEED.id, FEED_A.id, FEED_B.id]);
    const updated = await toolByName('update_feed').execute({ feed_id: FEED_A.id, category: 'talk' });
    expect(updated.ok).toBe(true);
    expect(JSON.stringify(updated)).not.toContain('rebuild.fm/rebuildfm');
    expect(saveFeed.mock.calls[0][0]).toBe('tok-owner');
    expect(saveFeed.mock.calls[0][1]).toMatchObject({ id: FEED_A.id, category: 'talk' });
    expect(await toolByName('delete_feed').execute({ feed_id: FEED_B.id, confirm: true })).toMatchObject({ ok: true });
    expect(deleteFeed).toHaveBeenCalledWith('tok-owner', FEED_B.id);
  });
});
