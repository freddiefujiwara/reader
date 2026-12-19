// WebMCP で AI エージェントに渡す書き込みツール。
// 画面 (オーナーのログイン中) でできる書き込みだけを、画面と同じ
// API・同じ処理で行う。新しいサーバーのアクションは作らない。
//
// セッションの確認 (どのツールも同じ):
// - 使えるのはオーナーのセッション (Google でログイン) の間だけ。
//   共有リンク (マジックリンク) は読み取り専用で、画面と同じく
//   書き込みはできない (サーバー側でも forbidden)。
// - リクエストの直前ごとに、ページのセッションが開始時と同じもの
//   (オブジェクトごと同じ = ログインし直していない) で、この端末に
//   保存されたセッションと同じトークンで、期限切れでないことを確かめる。
// - await の後にも同じ確認をしてから、結果を返したり画面へ反映したり
//   する。変わっていたらエラーを返し、画面には何も反映しない。
//
// 返さないもの: セッショントークン・フィードの URL (購読 URL に
// トークンや認証情報が入ることがある)・共有リンク・API の URL。
// フィード名は画面と同じ feedDisplayName を使う。

import { feedDisplayName } from './listState.js';
import {
  buildSaveFeedPayload,
  createFeedForm,
  feedFormFromFeed,
  isFeedFormDirty,
  moveItemToIndex,
  normalizeStarSettings,
  planFeedAdd,
  resolveFeedAddForm,
  suggestedSettingsForUrl,
  validateFeedUrl,
  youtubeChannelIdFromUrl,
} from './feedAdmin.js';

// 画面の「すべて既読」が確認を出す件数 (App.vue の MARK_ALL_CONFIRM_THRESHOLD)。
export const MARK_ALL_CONFIRM_THRESHOLD = 100;

const NOT_SIGNED_IN = { error: 'Not signed in. Sign in to the reader with Google first.' };
const READ_ONLY = { error: 'This page is signed in with a read-only share link. Changes need the owner\'s Google sign-in, as on the screen.' };
const SESSION_ENDED = { error: 'The sign-in changed or ended (signed out, signed in again or expired), so the tool stopped and returns no result. If a request had already gone out, the change may have been saved; check on the page after signing in again.' };
const STILL_LOADING = { error: 'Articles are still loading. Try again in a few seconds.' };

class SessionChanged extends Error {
  constructor() {
    super('session_changed');
    this.sessionChanged = true;
  }
}

const text = (value) => (typeof value === 'string' ? value : '');
const clip = (value, max) => {
  const s = text(value).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

// エラーの中身は固定の短いコードだけを返す (生のメッセージには URL など
// が混ざりうるため)。
function errorCode(e) {
  const message = text(e && e.message);
  if (/^[a-z_]{1,40}$/.test(message) || /^HTTP \d{3}$/.test(message)) return message;
  return 'network_error';
}

// ツール1回分のセッションの見張り。開始時のセッションを覚え、
// still() で「まだ同じで有効か」を確かめる。
function openGuard(deps) {
  const session = deps.getSession();
  if (!session || !session.token) return { refused: NOT_SIGNED_IN };
  if (session.role !== 'owner') return { refused: READ_ONLY };
  const still = () => {
    if (deps.getSession() !== session) return false;
    const stored = deps.loadStoredSession();
    if (!stored || stored.token !== session.token) return false;
    if (stored.expiresAt) {
      const exp = Date.parse(stored.expiresAt);
      if (!Number.isNaN(exp) && exp <= deps.now()) return false;
    }
    return true;
  };
  if (!still()) return { refused: SESSION_ENDED };
  return { token: session.token, still };
}

// サーバーへのリクエストは必ずここを通す: 直前に確認し、そのセッションの
// トークンで送り、戻ったら (失敗でも) もう一度確認する。
async function call(g, fn, ...args) {
  if (!g.still()) throw new SessionChanged();
  let result;
  try {
    result = await fn(g.token, ...args);
  } catch (e) {
    if (!g.still()) throw new SessionChanged();
    throw e;
  }
  if (!g.still()) throw new SessionChanged();
  return result;
}

// API エラーをツールの戻り値にする。セッション失効は画面と同じ共通処理へ。
function failure(deps, g, e, what) {
  if (e && e.sessionChanged) return SESSION_ENDED;
  if (e && e.message === 'unauthorized') {
    if (g.still()) deps.onUnauthorized(e);
    return { error: 'The session has expired. Sign in on the page again.' };
  }
  if (e && e.message === 'forbidden') return READ_ONLY;
  if (e && e.message === 'invalid') {
    return { error: `Could not ${what}: ${clip(e.serverMessage, 200) || 'the server rejected the values.'}` };
  }
  if (e && e.message === 'not_found') return { error: `Could not ${what}: not found.` };
  return { error: `Could not ${what} (${errorCode(e)}).` };
}

function feedSummary(feed) {
  return {
    id: feed.id,
    title: feedDisplayName(feed),
    category: text(feed.category).trim(),
  };
}

// 編集できる項目 (画面の編集フォームと同じ)。
const SORT_DIRECTIONS = ['desc', 'asc'];
const STAR_MODES = ['', 'none', 'recent', 'all'];
const PAST_GUARDS = ['skip', 'read', 'off'];

function intIn(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

// deps:
//   getSession()          ページのセッション ({ token, role, expiresAt })
//   loadStoredSession()   この端末に保存されたセッション
//   now()                 現在時刻 (ミリ秒)
//   getSnapshot()         { loading, feeds, articles } (画面の一覧)
//   getStarSettings()     スター選定の全体設定 (画面の現在値)
//   api                   { listFeeds, saveFeed, deleteFeed, reorderFeeds,
//                           setStarSettings, revokeShareLink } (api.js)
//   fetchFeedXml(url)     追加時のフィード取得 (画面と同じ取得経路)
//   screen                画面側の処理 (App.vue):
//     setRead(article, isRead) -> Promise<boolean>
//     canStar(article) -> boolean
//     setStar(article, on, { isCurrent }) -> Promise<'ok'|'failed'|'session_changed'|'expired'>
//     unreadInScope({ feedId, category }) -> number
//     markAllRead({ feedId, category }) -> Promise<boolean>
//     feedsChanged({ saved, deletedId })  管理一覧とタイムラインの反映
//     starSettingsSaved(settings)
//     shareRevoked()
//   onUnauthorized(e)     セッション失効の共通処理 (expireIfUnauthorized)
export function buildReaderWriteTools(deps) {
  const snapshot = () => deps.getSnapshot() || {};
  const findArticle = (id) => (snapshot().articles || []).find((a) => a && a.id === id);
  const articleId = (input) => text(input && input.id).trim();
  const listAdminFeeds = async (g) => {
    const payload = await call(g, deps.api.listFeeds);
    return Array.isArray(payload && payload.feeds) ? payload.feeds.filter(Boolean) : [];
  };

  return [
    {
      name: 'mark_article_read',
      description: 'Mark one article as read (or unread with read: false) as the signed-in owner, like the read button on the screen. Synced to the owner\'s other devices.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Article id from list_articles.' },
          read: { type: 'boolean', description: 'true = read (default), false = unread.' },
        },
        required: ['id'],
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
      async execute(input = {}) {
        const g = openGuard(deps);
        if (g.refused) return g.refused;
        const id = articleId(input);
        if (!id) return { error: 'id is required.' };
        if (input.read !== undefined && typeof input.read !== 'boolean') return { error: 'read must be true or false.' };
        const isRead = input.read !== false;
        const article = findArticle(id);
        if (!article) return snapshot().loading ? STILL_LOADING : { error: `No article with id "${clip(id, 100)}".` };
        // 画面の既読ボタンと同じ処理 (画面とこの端末のデータへ書き、
        // 既読同期を予約する)。直前に確かめたセッションのまま同じ tick で始める。
        if (!g.still()) return SESSION_ENDED;
        const saved = await deps.screen.setRead(article, isRead);
        if (!g.still()) return SESSION_ENDED;
        if (!saved) return { error: 'Could not save the read state on this device.' };
        return { ok: true, id, is_read: isRead };
      },
    },
    {
      name: 'mark_all_read',
      description: `Mark every unread article as read as the signed-in owner, like "mark all read" on the screen: all feeds, one feed (feed_id) or one category. When ${MARK_ALL_CONFIRM_THRESHOLD} or more articles would change, the screen asks first, so confirm: true is required.`,
      inputSchema: {
        type: 'object',
        properties: {
          feed_id: { type: 'string', description: 'Only this feed (from list_feeds). Takes priority over category.' },
          category: { type: 'string', description: 'Only feeds in this category (exact name).' },
          confirm: { type: 'boolean', description: `Required as true when ${MARK_ALL_CONFIRM_THRESHOLD} or more articles would be marked.` },
        },
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
      async execute(input = {}) {
        const g = openGuard(deps);
        if (g.refused) return g.refused;
        const snap = snapshot();
        if (snap.loading && !(snap.articles || []).length) return STILL_LOADING;
        const feedId = text(input.feed_id).trim();
        const category = feedId ? '' : text(input.category).trim();
        const feeds = (snap.feeds || []).filter(Boolean);
        if (feedId && !feeds.some((f) => f.id === feedId)) return { error: `No feed with id "${clip(feedId, 100)}".` };
        if (category && !feeds.some((f) => text(f.category).trim() === category)) return { error: `No category "${clip(category, 100)}".` };
        const scope = { feedId, category };
        const count = deps.screen.unreadInScope(scope);
        if (count === 0) return { ok: true, marked: 0 };
        if (count >= MARK_ALL_CONFIRM_THRESHOLD && input.confirm !== true) {
          return { error: `This would mark ${count} articles as read. Set confirm: true once the user has agreed.` };
        }
        if (!g.still()) return SESSION_ENDED;
        const saved = await deps.screen.markAllRead(scope);
        if (!g.still()) return SESSION_ENDED;
        if (!saved) return { error: 'Could not save the read state on this device.' };
        return { ok: true, marked: count, ...(feedId ? { feed_id: feedId } : {}), ...(category ? { category } : {}) };
      },
    },
    {
      name: 'star_article',
      description: 'Star or unstar one YouTube article as the signed-in owner, like the star button on the screen (only YouTube feeds have it). Starring also asks the owner\'s home server to extract the audio for playback, as the button does.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Article id from list_articles.' },
          starred: { type: 'boolean', description: 'true = star, false = unstar.' },
        },
        required: ['id', 'starred'],
      },
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: true },
      async execute(input = {}) {
        const g = openGuard(deps);
        if (g.refused) return g.refused;
        const id = articleId(input);
        if (!id) return { error: 'id is required.' };
        if (typeof input.starred !== 'boolean') return { error: 'starred must be true or false.' };
        const article = findArticle(id);
        if (!article) return snapshot().loading ? STILL_LOADING : { error: `No article with id "${clip(id, 100)}".` };
        if (!deps.screen.canStar(article)) return { error: 'Only articles of YouTube feeds can be starred.' };
        if (!g.still()) return SESSION_ENDED;
        // 画面のスターボタンと同じ処理。set_star を送る直前と戻った後に
        // isCurrent で確かめる (変わっていたら画面の変更も元に戻る)。
        const outcome = await deps.screen.setStar(article, input.starred, { isCurrent: g.still });
        if (outcome === 'session_changed' || !g.still()) return SESSION_ENDED;
        if (outcome === 'expired') return { error: 'The session has expired. Sign in on the page again.' };
        if (outcome !== 'ok') return { error: 'Could not save the star.' };
        return { ok: true, id, starred: input.starred };
      },
    },
    {
      name: 'add_feed',
      description: 'Subscribe to a new feed as the signed-in owner, like "add feed" in the feed admin: an https RSS/Atom URL, a YouTube channel page or @handle, or a YouTube playlist. The title is taken from the feed. The URL is never returned.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'https URL of the feed, YouTube channel or playlist.' },
          category: { type: 'string', description: 'Category (genre) for the feed. Optional.' },
        },
        required: ['url'],
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
      async execute(input = {}) {
        const g = openGuard(deps);
        if (g.refused) return g.refused;
        const url = text(input.url).trim();
        if (!url) return { error: 'url is required.' };
        if (url.length > 2000) return { error: 'url is too long.' };
        const urlProblem = validateFeedUrl(url);
        if (urlProblem) return { error: urlProblem };
        const category = text(input.category).trim();
        if (category.length > 100) return { error: 'category must be 100 characters or fewer.' };
        // 画面の追加フォームと同じ: 種別からの提案値を入れ、YouTube は
        // 取得せずタイトル '' で、それ以外は取得してタイトルを決める。
        const form = { ...createFeedForm(), url, category, ...suggestedSettingsForUrl(url) };
        let payload;
        try {
          const mode = planFeedAdd(form).mode;
          if (mode === 'youtube' || mode === 'playlist') {
            payload = buildSaveFeedPayload({ ...form, title: '' });
          } else {
            let xml;
            try {
              xml = await call(g, (_token) => deps.fetchFeedXml(url));
            } catch (e) {
              if (e && e.sessionChanged) throw e;
              return { error: `Could not fetch the feed, so it was not added (${errorCode(e)}).` };
            }
            const resolved = resolveFeedAddForm(form, { xml });
            if (!resolved.ok) return { error: resolved.message };
            payload = buildSaveFeedPayload(resolved.form);
          }
          const result = await call(g, deps.api.saveFeed, payload);
          deps.screen.feedsChanged({});
          const saved = result && result.feed && result.feed.id ? result.feed : null;
          return {
            ok: true,
            feed: saved
              ? feedSummary(saved)
              : { id: null, title: payload.title || '(set by the server later)', category: payload.category },
          };
        } catch (e) {
          return failure(deps, g, e, 'add the feed');
        }
      },
    },
    {
      name: 'update_feed',
      description: 'Change a feed\'s settings as the signed-in owner, like editing it in the feed admin. Only the fields you give change; the URL cannot be changed.',
      inputSchema: {
        type: 'object',
        properties: {
          feed_id: { type: 'string', description: 'Feed id from list_feeds.' },
          title: { type: 'string', description: 'New title. Empty keeps the current one.' },
          category: { type: 'string', description: 'Category (genre). "" for none.' },
          sort_direction: { type: 'string', enum: SORT_DIRECTIONS, description: 'desc = newest first, asc = oldest first.' },
          sync_deletes: { type: 'boolean', description: 'Remove articles that disappear from the feed.' },
          star_mode: { type: 'string', enum: STAR_MODES, description: 'Which articles get stars: "" follows the global setting, none, recent (newest N), all.' },
          star_count: { type: 'integer', minimum: 1, maximum: 100, description: 'N for star_mode recent.' },
          star_min_sec: { type: 'integer', minimum: 0, maximum: 3600, description: 'With star_mode recent, skip videos shorter than this many seconds.' },
          past_guard: { type: 'string', enum: PAST_GUARDS, description: 'Old articles on first fetch: skip, read (import as read) or off (import as unread).' },
          prune_exempt: { type: 'boolean', description: 'true = never clean up this feed\'s old articles on this device.' },
        },
        required: ['feed_id'],
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
      async execute(input = {}) {
        const g = openGuard(deps);
        if (g.refused) return g.refused;
        const feedId = text(input.feed_id).trim();
        if (!feedId) return { error: 'feed_id is required.' };
        const changes = {};
        if (input.title !== undefined) {
          if (typeof input.title !== 'string' || input.title.length > 300) return { error: 'title must be text of 300 characters or fewer.' };
          changes.title = input.title;
        }
        if (input.category !== undefined) {
          if (typeof input.category !== 'string' || input.category.trim().length > 100) return { error: 'category must be text of 100 characters or fewer.' };
          changes.category = input.category;
        }
        if (input.sort_direction !== undefined) {
          if (!SORT_DIRECTIONS.includes(input.sort_direction)) return { error: 'sort_direction must be "desc" or "asc".' };
          changes.sortDirection = input.sort_direction;
        }
        if (input.sync_deletes !== undefined) {
          if (typeof input.sync_deletes !== 'boolean') return { error: 'sync_deletes must be true or false.' };
          changes.syncDeletes = input.sync_deletes;
        }
        if (input.star_mode !== undefined) {
          if (!STAR_MODES.includes(input.star_mode)) return { error: 'star_mode must be "", "none", "recent" or "all".' };
          changes.starMode = input.star_mode;
        }
        if (input.star_count !== undefined) {
          if (!intIn(input.star_count, 1, 100)) return { error: 'star_count must be a whole number from 1 to 100.' };
          changes.starCount = input.star_count;
        }
        if (input.star_min_sec !== undefined) {
          if (!intIn(input.star_min_sec, 0, 3600)) return { error: 'star_min_sec must be a whole number from 0 to 3600.' };
          changes.starMinSec = input.star_min_sec;
        }
        if (input.past_guard !== undefined) {
          if (!PAST_GUARDS.includes(input.past_guard)) return { error: 'past_guard must be "skip", "read" or "off".' };
          changes.pastGuard = input.past_guard;
        }
        if (input.prune_exempt !== undefined) {
          if (typeof input.prune_exempt !== 'boolean') return { error: 'prune_exempt must be true or false.' };
          changes.pruneExempt = input.prune_exempt ? 'on' : 'off';
        }
        if (!Object.keys(changes).length) return { error: 'Give at least one field to change.' };
        try {
          // 編集フォームと同じく、管理一覧のフィード (サーバーの現在値) を元にする。
          const base = (await listAdminFeeds(g)).find((f) => f.id === feedId);
          if (!base) return { error: `No feed with id "${clip(feedId, 100)}".` };
          const form = { ...feedFormFromFeed(base), ...changes };
          if (!isFeedFormDirty(base, form)) return { ok: true, unchanged: true, feed: feedSummary(base) };
          const payload = buildSaveFeedPayload(form, base);
          await call(g, deps.api.saveFeed, payload);
          deps.screen.feedsChanged({ saved: payload });
          return {
            ok: true,
            feed: {
              ...feedSummary(payload),
              sort_direction: payload.sortDirection,
              sync_deletes: payload.syncDeletes,
              star_mode: payload.starMode,
              star_count: payload.starCount,
              star_min_sec: payload.starMinSec,
              past_guard: payload.pastGuard,
              prune_exempt: payload.pruneExempt === 'on',
            },
          };
        } catch (e) {
          return failure(deps, g, e, 'update the feed');
        }
      },
    },
    {
      name: 'delete_feed',
      description: 'Unsubscribe from a feed and delete its articles as the signed-in owner, like "delete" in the feed admin. This cannot be undone, and the screen asks first, so confirm: true is required. YouTube channel feeds follow the YouTube subscriptions and cannot be deleted here.',
      inputSchema: {
        type: 'object',
        properties: {
          feed_id: { type: 'string', description: 'Feed id from list_feeds.' },
          confirm: { type: 'boolean', description: 'Must be true: the user agreed to delete this feed.' },
        },
        required: ['feed_id', 'confirm'],
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
      async execute(input = {}) {
        const g = openGuard(deps);
        if (g.refused) return g.refused;
        const feedId = text(input.feed_id).trim();
        if (!feedId) return { error: 'feed_id is required.' };
        if (input.confirm !== true) return { error: 'Deleting a feed cannot be undone. Set confirm: true once the user has agreed.' };
        try {
          const feed = (await listAdminFeeds(g)).find((f) => f.id === feedId);
          if (!feed) return { error: `No feed with id "${clip(feedId, 100)}".` };
          if (youtubeChannelIdFromUrl(feed.url)) {
            return { error: 'This is a YouTube channel feed. Unsubscribe on YouTube instead; it then disappears from the reader.' };
          }
          try {
            await call(g, deps.api.deleteFeed, feedId);
          } catch (e) {
            // 画面と同じく、既に消えていたら一覧からも落とす。
            if (e && e.message === 'not_found') {
              deps.screen.feedsChanged({ deletedId: feedId });
              return { error: 'That feed was already deleted.' };
            }
            throw e;
          }
          deps.screen.feedsChanged({ deletedId: feedId });
          return { ok: true, deleted: feedSummary(feed) };
        } catch (e) {
          return failure(deps, g, e, 'delete the feed');
        }
      },
    },
    {
      name: 'move_feed',
      description: 'Move a feed to another place in the feed order as the signed-in owner, like dragging it in the feed admin. position 1 is the top.',
      inputSchema: {
        type: 'object',
        properties: {
          feed_id: { type: 'string', description: 'Feed id from list_feeds.' },
          position: { type: 'integer', minimum: 1, description: 'New place, 1 = first.' },
        },
        required: ['feed_id', 'position'],
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
      async execute(input = {}) {
        const g = openGuard(deps);
        if (g.refused) return g.refused;
        const feedId = text(input.feed_id).trim();
        if (!feedId) return { error: 'feed_id is required.' };
        if (!Number.isInteger(input.position) || input.position < 1) return { error: 'position must be a whole number, 1 or more.' };
        try {
          const feeds = await listAdminFeeds(g);
          const from = feeds.findIndex((f) => f.id === feedId);
          if (from < 0) return { error: `No feed with id "${clip(feedId, 100)}".` };
          const to = Math.min(input.position, feeds.length) - 1;
          if (to === from) return { ok: true, unchanged: true, feed_id: feedId, position: to + 1 };
          const next = moveItemToIndex(feeds, from, to);
          if (!next) return { error: 'Could not move the feed.' };
          await call(g, deps.api.reorderFeeds, next.map((f) => f.id));
          deps.screen.feedsChanged({});
          return { ok: true, feed_id: feedId, position: to + 1 };
        } catch (e) {
          return failure(deps, g, e, 'move the feed');
        }
      },
    },
    {
      name: 'update_star_settings',
      description: 'Change the global star rule (which YouTube articles get stars) as the signed-in owner, like the global settings tab of the feed admin. Feeds without their own rule follow it. Fields you leave out stay as they are.',
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['none', 'recent', 'all'], description: 'none, recent (newest N per feed) or all.' },
          count: { type: 'integer', minimum: 1, maximum: 20, description: 'N for recent.' },
          min_sec: { type: 'integer', minimum: 0, maximum: 86400, description: 'Skip videos shorter than this many seconds.' },
        },
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
      async execute(input = {}) {
        const g = openGuard(deps);
        if (g.refused) return g.refused;
        const current = normalizeStarSettings(deps.getStarSettings());
        const next = { ...current };
        if (input.mode !== undefined) {
          if (!['none', 'recent', 'all'].includes(input.mode)) return { error: 'mode must be "none", "recent" or "all".' };
          next.mode = input.mode;
        }
        if (input.count !== undefined) {
          if (!intIn(input.count, 1, 20)) return { error: 'count must be a whole number from 1 to 20.' };
          next.count = input.count;
        }
        if (input.min_sec !== undefined) {
          if (!intIn(input.min_sec, 0, 86400)) return { error: 'min_sec must be a whole number from 0 to 86400.' };
          next.minSec = input.min_sec;
        }
        if (input.mode === undefined && input.count === undefined && input.min_sec === undefined) {
          return { error: 'Give at least one of mode, count or min_sec.' };
        }
        try {
          const payload = await call(g, deps.api.setStarSettings, normalizeStarSettings(next));
          const saved = normalizeStarSettings(payload && payload.star_settings);
          deps.screen.starSettingsSaved(saved);
          return { ok: true, star_settings: { mode: saved.mode, count: saved.count, min_sec: saved.minSec } };
        } catch (e) {
          return failure(deps, g, e, 'save the star settings');
        }
      },
    },
    {
      name: 'revoke_share_link',
      description: 'Turn off the current read-only share link as the signed-in owner, like "revoke" on the share link tab. Anyone using that link loses access at once; this cannot be undone (a new link would have to be issued on the screen), and the screen asks first, so confirm: true is required.',
      inputSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'boolean', description: 'Must be true: the user agreed to revoke the link.' },
        },
        required: ['confirm'],
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      async execute(input = {}) {
        const g = openGuard(deps);
        if (g.refused) return g.refused;
        if (input.confirm !== true) return { error: 'Revoking the share link cannot be undone. Set confirm: true once the user has agreed.' };
        try {
          await call(g, deps.api.revokeShareLink);
          deps.screen.shareRevoked();
          return { ok: true, share_link_active: false };
        } catch (e) {
          return failure(deps, g, e, 'revoke the share link');
        }
      },
    },
  ];
}
