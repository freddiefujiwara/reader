// 非公開フィード (本人だけが読める RSS) を通常のフィードとして
// タイムラインへ取り込むための純粋な変換。非公開フィードはサーバーの
// フィード一覧には載らないため、ローカル側で合成フィードを作り、
// 記事は通常の取り込み (ingestFeedArticles) へそのまま流す。

export const PRIVATE_FEED_CATEGORY = '個人';
const PRIVATE_PREFIX = 'private:';
const GMAIL_INBOX_URL = 'https://mail.google.com/mail/u/0/#inbox';

// 非公開フィードのソース ID から、ローカルのフィード ID を作る。
export function privateFeedId(sourceId) {
  return typeof sourceId === 'string' && sourceId ? PRIVATE_PREFIX + sourceId : '';
}

export function isPrivateFeedId(id) {
  return typeof id === 'string' && id.startsWith(PRIVATE_PREFIX);
}

// ローカルのフィード ID からソース ID へ戻す (非公開でなければ空)。
export function privateSourceId(feedId) {
  return isPrivateFeedId(feedId) ? feedId.slice(PRIVATE_PREFIX.length) : '';
}

// 非公開フィード1件分のローカルフィードレコード。通常フィードと
// 同じ形にそろえ、カテゴリは「個人」へ固定する。取得は非公開API
// 経由なので URL は持たない。削除同期はオンにし、元の集合 (未読)
// から外れた記事は次回の取り込みで消す。過去分ガードは通常の
// 既定どおり skip、ローカル掃除の対象外にもしない。
export function privateFeedRecord(source) {
  const id = privateFeedId(source?.id);
  if (!id) return null;
  const title = typeof source?.title === 'string' && source.title ? source.title : source.id;
  return {
    id,
    title,
    url: '',
    category: PRIVATE_FEED_CATEGORY,
    sortDirection: 'desc',
    syncDeletes: true,
    starMode: 'recent',
    starCount: 3,
    starMinSec: 90,
    pastGuard: 'skip',
    pruneExempt: 'off',
  };
}

// 記事のリンク。非公開API が元の GUID (Gmail のメッセージ ID) を
// 返しているときは、そのメールを開く URL にする。無いときは
// 受信トレイへのリンクで代替する (メール自体への直リンクは作れない)。
export function privateItemLink(item) {
  const guid = typeof item?.guid === 'string' ? item.guid : '';
  return guid ? `${GMAIL_INBOX_URL}/${encodeURIComponent(guid)}` : GMAIL_INBOX_URL;
}

// 非公開API の item を、ingestFeedArticles が扱う entry の形へ変換
// する。同一性は GUID (無ければ item の ID) で保ち、取り込み側が
// フィード ID と組み合わせて安定した記事 ID を作る。
export function privateItemToEntry(item) {
  if (!item || typeof item !== 'object') return null;
  const guid = (typeof item.guid === 'string' && item.guid)
    || (typeof item.id === 'string' && item.id) || '';
  if (!guid) return null;
  return {
    guid,
    link: privateItemLink(item),
    title: typeof item.title === 'string' ? item.title : '',
    publishedAt: typeof item.date === 'string' ? item.date : '',
    summary: typeof item.summary === 'string' ? item.summary : '',
    content: '',
    author: typeof item.author === 'string' ? item.author : '',
  };
}

export function privateItemsToEntries(items) {
  return (Array.isArray(items) ? items : []).map(privateItemToEntry).filter(Boolean);
}
