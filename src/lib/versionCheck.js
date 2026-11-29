// 新しい版が配信されていないかを確かめるヘルパー。
// ホーム画面に追加したアプリ (PWA) では、開いた時点の画面 (JS) が
// 保持され続け、新しい版が配信されても切り替わらない。Service
// Worker は無い構成なので、配信中の index.html を取り直して、
// いま読み込まれているエントリ JS (assets/index-<hash>.js) の
// ファイル名と比べることで、新版の有無を判定する。

// 配信中 HTML のテキストからエントリ JS のファイル名を抜く。
// 見つからなければ null。
export function extractEntryScriptName(html) {
  if (typeof html !== 'string') return null;
  const m = html.match(/assets\/(index-[A-Za-z0-9_-]+\.js)/);
  return m ? m[1] : null;
}

// document の script 要素から、エントリ JS の src を探す。
// 開発サーバーやテスト環境では見つからず null。
function entryScriptSrc(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  for (const s of doc.querySelectorAll('script[src]')) {
    const src = s.src || '';
    if (extractEntryScriptName(src)) return src;
  }
  return null;
}

// いま動いているエントリ JS のファイル名。取れなければ null。
export function currentEntryScriptName(doc = document) {
  const src = entryScriptSrc(doc);
  return src ? extractEntryScriptName(src) : null;
}

// 配信中 HTML の URL を、いまのエントリ JS の場所から組み立てる
// (…/reader/assets/index-*.js → …/reader/)。取れなければ null。
export function appRootUrl(doc = document) {
  const src = entryScriptSrc(doc);
  if (!src) return null;
  return src.slice(0, src.indexOf('assets/'));
}

// 配信中の HTML をキャッシュを避けて取得し、エントリ JS の
// ファイル名を返す。失敗・未検出は null (「不明」として扱う)。
export async function deployedEntryScriptName(url, fetchImpl = fetch) {
  if (!url) return null;
  try {
    const res = await fetchImpl(url, { cache: 'no-store' });
    if (!res || !res.ok) return null;
    return extractEntryScriptName(await res.text());
  } catch {
    return null;
  }
}

// 手元の版と配信中の版の関係。どちらか分からなければ 'unknown'。
export function versionStatus(currentName, deployedName) {
  if (!currentName || !deployedName) return 'unknown';
  return currentName === deployedName ? 'current' : 'update';
}

// 新しい版が配信されていることが確実なときだけ true を返す。
// 取得失敗などの「不明」では false (静かに諦める)。
export async function detectNewVersion({ doc = document, fetchImpl = fetch } = {}) {
  const current = currentEntryScriptName(doc);
  if (!current) return false;
  const deployed = await deployedEntryScriptName(appRootUrl(doc), fetchImpl);
  return versionStatus(current, deployed) === 'update';
}

// キャッシュを確実に避けて、同じパスへ遷移するための URL。
// クエリに時刻を付けると HTML を取り直すことになり、新しい
// HTML が指す新しいアセット (ハッシュ付きの名前) が読まれる。
export function buildReloadUrl(loc = window.location, now = Date.now()) {
  return `${loc.pathname}?v=${now}${loc.hash || ''}`;
}
