import { describe, it, expect } from 'vitest';
import { buildReaderTools } from '../src/lib/webmcpTools.js';

const feeds = [
  { id: 'f1', title: 'Tech', url: 'https://a.example/rss', category: 'news', unreadCount: 2 },
  { id: 'f2', title: '', url: 'https://b.example/rss', category: 'podcast', unreadCount: 1 },
];
const articles = [
  { id: 'a1', feedId: 'f1', feedTitle: 'Tech', title: 'Vue 4 released', link: 'https://a.example/1', publishedAt: '2026-12-18T10:00:00Z', summary: 'Big news about Vue', content: 'Full text '.repeat(10), author: 'Ann', isRead: false, starred: true },
  { id: 'a2', feedId: 'f1', feedTitle: 'Tech', title: 'Old post', link: 'https://a.example/2', publishedAt: '2026-12-10T10:00:00Z', summary: 'x'.repeat(500), content: '', isRead: true, starred: false },
  { id: 'a3', feedId: 'f2', feedTitle: 'b.example', title: 'Episode 3', link: 'https://b.example/3', publishedAt: '2026-12-17T10:00:00Z', summary: 'talk', content: '', isRead: false, starred: false },
];

function tools(snapshot) {
  const list = buildReaderTools({ getSnapshot: () => snapshot });
  return Object.fromEntries(list.map((t) => [t.name, t]));
}
const ready = { signedIn: true, loading: false, feeds, articles };

describe('reader WebMCP tools', () => {
  it('3つの読み取り専用ツールを持ち、記事を返すツールは untrusted を付ける', () => {
    const list = buildReaderTools({ getSnapshot: () => ready });
    expect(list.map((t) => t.name)).toEqual(['list_feeds', 'list_articles', 'get_article']);
    list.forEach((t) => {
      expect(t.annotations.readOnlyHint).toBe(true);
      expect(t.inputSchema.type).toBe('object');
      expect(typeof t.description).toBe('string');
    });
    expect(list[0].annotations.untrustedContentHint).toBeUndefined();
    expect(list[1].annotations.untrustedContentHint).toBe(true);
    expect(list[2].annotations.untrustedContentHint).toBe(true);
  });

  it('未サインイン・読み込み中はエラーを返す (投げない)', async () => {
    const out = await tools({ signedIn: false, feeds: [], articles: [] }).list_feeds.execute({});
    expect(out.error).toMatch(/Not signed in/);
    expect((await tools(null).list_articles.execute()).error).toMatch(/Not signed in/);
    const loading = await tools({ signedIn: true, loading: true, feeds: [], articles: [] }).get_article.execute({ id: 'a1' });
    expect(loading.error).toMatch(/loading/);
  });

  it('list_feeds はフィードと未読数を返し、カテゴリで絞れる', async () => {
    const t = tools(ready);
    const all = await t.list_feeds.execute({});
    expect(all.total).toBe(2);
    expect(all.unread_total).toBe(3);
    // タイトルが無いフィードは画面と同じくホスト名 (URL そのものは返さない)。
    expect(all.feeds[1]).toEqual({ id: 'f2', title: 'b.example', category: 'podcast', unread_count: 1 });
    const news = await t.list_feeds.execute({ category: 'news' });
    expect(news.feeds.map((f) => f.id)).toEqual(['f1']);
    expect((await t.list_feeds.execute()).total).toBe(2);
  });

  it('list_articles は条件で絞り、要約を短く切る', async () => {
    const t = tools(ready);
    const all = await t.list_articles.execute({});
    expect(all.total_matches).toBe(3);
    expect(all.articles[1].summary.length).toBe(201);
    expect((await t.list_articles.execute({ unread_only: true })).articles.map((a) => a.id)).toEqual(['a1', 'a3']);
    expect((await t.list_articles.execute({ starred_only: true })).articles.map((a) => a.id)).toEqual(['a1']);
    expect((await t.list_articles.execute({ feed_id: 'f2' })).articles.map((a) => a.id)).toEqual(['a3']);
    expect((await t.list_articles.execute({ category: 'news' })).articles.map((a) => a.id)).toEqual(['a1', 'a2']);
    expect((await t.list_articles.execute({ query: 'VUE' })).articles.map((a) => a.id)).toEqual(['a1']);
    const limited = await t.list_articles.execute({ limit: 1 });
    expect(limited.articles).toHaveLength(1);
    expect(limited.total_matches).toBe(3);
    expect((await t.list_articles.execute({ limit: 0 })).articles).toHaveLength(1);
    expect((await t.list_articles.execute({ limit: 1000 })).articles).toHaveLength(3);
  });

  it('list_articles の limit は既定 20・上限 100', async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ id: `m${i}`, feedId: 'f1', title: `t${i}` }));
    const t = tools({ signedIn: true, feeds, articles: many });
    expect((await t.list_articles.execute({})).articles).toHaveLength(20);
    expect((await t.list_articles.execute({ limit: 500 })).articles).toHaveLength(100);
  });

  it('get_article は全文を返し、無い ID はエラー', async () => {
    const t = tools(ready);
    const a = await t.get_article.execute({ id: 'a1' });
    expect(a.title).toBe('Vue 4 released');
    expect(a.author).toBe('Ann');
    expect(a.content).toBe('Full text '.repeat(10).trim());
    expect(a.is_read).toBe(false);
    expect((await t.get_article.execute({ id: 'nope' })).error).toMatch(/No article/);
  });

  it('フィードの URL (認証情報・トークン入り) はどのツールからも返さない', async () => {
    const secretFeeds = [
      { id: 'p1', title: '', url: 'https://user:hunter2@private.example/rss?token=SECRET123', category: 'paid', unreadCount: 1 },
      { id: 'p2', title: '  ', url: 'not a url ?token=SECRET123', category: 'paid', unreadCount: 0 },
      { id: 'p3', title: 'Named', url: 'https://named.example/feed?key=SECRET123', category: 'paid', unreadCount: 0 },
    ];
    const secretArticles = [
      // 記事側の feedTitle に URL が残っていても使わない。
      { id: 's1', feedId: 'p1', feedTitle: 'https://user:hunter2@private.example/rss?token=SECRET123', title: 'Members only', link: 'https://private.example/posts/1', summary: 's', content: 'c' },
      { id: 's2', feedId: 'gone', feedTitle: 'https://gone.example/rss?token=SECRET123', title: 'Orphan', link: 'https://gone.example/2' },
      { id: 's3', feedId: 'p3', feedTitle: 'Named', title: 'Named post', link: 'https://named.example/3' },
    ];
    const t = tools({ signedIn: true, loading: false, feeds: secretFeeds, articles: secretArticles });
    const listed = await t.list_feeds.execute({});
    expect(listed.feeds.map((f) => f.title)).toEqual(['private.example', 'p2', 'Named']);
    const arts = await t.list_articles.execute({});
    expect(arts.articles.map((a) => a.feed_title)).toEqual(['private.example', 'gone', 'Named']);
    const one = await t.get_article.execute({ id: 's1' });
    expect(one.feed_title).toBe('private.example');
    const everything = JSON.stringify([listed, arts, one, await t.get_article.execute({ id: 's2' })]);
    expect(everything).not.toMatch(/SECRET123|hunter2|\/rss/);
  });
});
