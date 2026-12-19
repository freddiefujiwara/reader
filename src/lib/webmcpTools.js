// WebMCP で AI エージェントに渡すツール (読み取り専用)。
// 画面がすでに持っている一覧 (state.feeds / state.articles) をそのまま
// 読むだけで、サーバーへの新しい通信や書き込みはしない。
// 記事の本文は他人が書いたテキストなので untrustedContentHint を付ける。
// フィードの URL は返さない (購読 URL にトークンや認証情報が入ることがある)。
// フィード名は画面と同じ feedDisplayName (タイトル → ホスト名 → ID) を使う。

import { feedDisplayName } from './listState.js';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const SUMMARY_CHARS = 200;
const CONTENT_CHARS = 4000;

function trimText(text, max) {
  const s = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function clampLimit(value) {
  const n = Number.isFinite(value) ? Math.floor(value) : DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, n));
}

function categoryOf(feed) {
  return typeof feed?.category === 'string' ? feed.category.trim() : '';
}

// 読めない状態なら { error } を、読めるなら null を返す。
function unavailable(snapshot) {
  if (!snapshot || !snapshot.signedIn) return { error: 'Not signed in. Sign in to the reader first.' };
  if (snapshot.loading && !(snapshot.articles || []).length) {
    return { error: 'Articles are still loading. Try again in a few seconds.' };
  }
  return null;
}

// 記事のフィード名。一覧にあるフィードなら画面と同じ表示名、
// 無ければ (削除済みなど) フィード ID。記事側の値はそのまま信用しない。
function feedNameOf(feeds, feedId) {
  const feed = (feeds || []).find((f) => f && f.id === feedId);
  return feed ? feedDisplayName(feed) : (typeof feedId === 'string' ? feedId : '');
}

function articleSummary(a, feeds) {
  return {
    id: a.id,
    feed_id: a.feedId,
    feed_title: feedNameOf(feeds, a.feedId),
    title: trimText(a.title, 300),
    link: a.link || '',
    published_at: a.publishedAt || '',
    is_read: !!a.isRead,
    starred: !!a.starred,
    summary: trimText(a.summary, SUMMARY_CHARS),
  };
}

// getSnapshot: () => ({ signedIn, loading, feeds, articles })
export function buildReaderTools({ getSnapshot }) {
  const read = () => getSnapshot() || {};

  return [
    {
      name: 'list_feeds',
      description: 'List the RSS feeds the user follows, with category and unread count.',
      inputSchema: {
        type: 'object',
        properties: {
          category: { type: 'string', description: 'Only feeds in this category (exact name). Optional.' },
        },
      },
      annotations: { readOnlyHint: true },
      async execute(input = {}) {
        const snap = read();
        const err = unavailable(snap);
        if (err) return err;
        const want = typeof input.category === 'string' ? input.category.trim() : '';
        const feeds = (snap.feeds || [])
          .filter((f) => f && (!want || categoryOf(f) === want))
          .map((f) => ({
            id: f.id,
            title: feedDisplayName(f),
            category: categoryOf(f),
            unread_count: f.unreadCount || 0,
          }));
        return {
          feeds,
          total: feeds.length,
          unread_total: feeds.reduce((n, f) => n + f.unread_count, 0),
        };
      },
    },
    {
      name: 'list_articles',
      description:
        'List articles from the followed feeds, newest first. Filter by feed, category, unread, starred or a text query. Returns short summaries; use get_article for the full text.',
      inputSchema: {
        type: 'object',
        properties: {
          feed_id: { type: 'string', description: 'Only articles of this feed id (from list_feeds).' },
          category: { type: 'string', description: 'Only articles of feeds in this category.' },
          unread_only: { type: 'boolean', description: 'Only unread articles. Default false.' },
          starred_only: { type: 'boolean', description: 'Only starred articles. Default false.' },
          query: { type: 'string', description: 'Case-insensitive text to find in the title or summary.' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT, description: 'How many articles to return.' },
        },
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input = {}) {
        const snap = read();
        const err = unavailable(snap);
        if (err) return err;
        const feeds = snap.feeds || [];
        let list = (snap.articles || []).filter(Boolean);
        if (typeof input.category === 'string' && input.category.trim()) {
          const c = input.category.trim();
          const ids = new Set(feeds.filter((f) => f && categoryOf(f) === c).map((f) => f.id));
          list = list.filter((a) => ids.has(a.feedId));
        }
        if (input.feed_id) list = list.filter((a) => a.feedId === input.feed_id);
        if (input.unread_only) list = list.filter((a) => !a.isRead);
        if (input.starred_only) list = list.filter((a) => a.starred);
        if (typeof input.query === 'string' && input.query.trim()) {
          const q = input.query.trim().toLowerCase();
          list = list.filter((a) => `${a.title || ''}\n${a.summary || ''}`.toLowerCase().includes(q));
        }
        const limit = clampLimit(input.limit);
        return {
          total_matches: list.length,
          articles: list.slice(0, limit).map((a) => articleSummary(a, feeds)),
        };
      },
    },
    {
      name: 'get_article',
      description: 'Get one article by id, with its full text (trimmed to about 4000 characters).',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Article id from list_articles.' },
        },
        required: ['id'],
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input = {}) {
        const snap = read();
        const err = unavailable(snap);
        if (err) return err;
        const article = (snap.articles || []).find((a) => a && a.id === input.id);
        if (!article) return { error: `No article with id "${input.id}".` };
        return {
          ...articleSummary(article, snap.feeds),
          author: article.author || '',
          summary: trimText(article.summary, CONTENT_CHARS),
          content: trimText(article.content, CONTENT_CHARS),
        };
      },
    },
  ];
}
