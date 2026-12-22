// フィード XML の取得。既定は url-fetch-gas をプロキシとして使う:
//   GET <exec>?u=<encodeURIComponent(fetchUrl)>&token=<値>
//   -> { url, content, error } (content がフィード XML の生テキスト)
// ただしフィードによってはブラウザから直接取れる (CORS の許可が
// ある) ため、学習済みのフィードは直接取得を先に試し、失敗したら
// プロキシへ落とす (逆の印なら逆順)。直接が速く、プロキシ側
// (GAS の UrlFetch) の上限事故にも巻き込まれないのが狙い。
// 失敗したフィードはその回だけ諦め、ローカルの記事を残す (呼び出し側の判断)。
import { parseFeedXmlChunked, isCompleteFeedXml } from './feedParse.js';
import { sha256Hex } from './articleId.js';
import { withRetry } from './retry.js';
import { DIRECT_FETCH_TIMEOUT_MS, planFetchOrder } from './fetchMode.js';

export { DIRECT_FETCH_TIMEOUT_MS, FETCH_MODE_REPROBE_MS, planFetchOrder, fetchPlanForRecord, applyFetchOutcome } from './fetchMode.js';

// url-fetch-gas の /exec URL (portfolio-treemap と同じデプロイ)。
export const URL_FETCH_API_URL =
  'https://script.google.com/macros/s/AKfycbx6iFGnB5EaSVedN5mk8F1L0iO9orwZZiOz_2m6wIRzHA1XsU555ib0Ex2LMCR1nLOvhw/exec';

// url-fetch-gas のトークン認証 (本番で有効化済み。トークンなしは
// {"error":"Error: Unauthorized."} になる)。値はビルド時に CI が
// GitHub Secret URL_FETCH_TOKEN を環境変数 VITE_URL_FETCH_TOKEN
// として渡し、Vite が import.meta.env 経由で埋め込む
// (portfolio-treemap と同じ方式)。未設定の環境 (テスト・ローカル)
// では token パラメータ自体を付けない。対象は url-fetch-gas 経由の
// 取得だけで、reader-gas へのリクエストには付けない。
export const URL_FETCH_TOKEN = (import.meta.env && import.meta.env.VITE_URL_FETCH_TOKEN) || '';

// 予備アカウント側のプロキシ。メイン側の UrlFetch 日次上限事故
// (2026-12-22) の逃がし先。応答形式が違う: { ok, status, content }。
export const FALLBACK_PROXY_URL =
  'https://script.google.com/macros/s/AKfycbzx_Bua75TNp2nbHO10TPHh71tK6hc_soA01j37XWqnGgGpnapEljLXE9S7lkYAloJw/exec';
// トークンは公開ビルドへ埋め込まず、ログイン後に reader-gas
// (action=fetch_proxy_token、オーナーセッションのみ) から取得して
// setFallbackProxyToken で渡す。未取得の間は空で、フォールバック
// せずメイン側のみで取得する。
let fallbackProxyToken = '';
export function setFallbackProxyToken(token) {
  fallbackProxyToken = typeof token === 'string' ? token : '';
}
export function getFallbackProxyToken() {
  return fallbackProxyToken;
}

export function fallbackProxyUrl(fetchUrl, base = FALLBACK_PROXY_URL, token = fallbackProxyToken) {
  return `${base}?token=${encodeURIComponent(token)}&url=${encodeURIComponent(fetchUrl)}`;
}

export function proxyUrl(fetchUrl, base = URL_FETCH_API_URL, token = URL_FETCH_TOKEN) {
  const url = `${base}?u=${encodeURIComponent(fetchUrl)}`;
  return token ? `${url}&token=${encodeURIComponent(token)}` : url;
}

// api.js と同じ方針: ネットワーク失敗 (TypeError) のときだけ1回送り直す。
function isRetryable(err) {
  return err instanceof TypeError;
}

export async function fetchFeedXml(fetchUrl, opts = {}) {
  try {
    return await fetchFeedXmlMain(fetchUrl, opts);
  } catch (mainError) {
    // メイン側が全滅したら予備プロキシへ落とす。
    const { fetcher = fetch, fallbackBase = FALLBACK_PROXY_URL, fallbackToken = fallbackProxyToken, timeoutMs = 30000 } = opts;
    if (!fallbackToken) throw mainError;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetcher(fallbackProxyUrl(fetchUrl, fallbackBase, fallbackToken), { signal: controller.signal });
    } catch {
      throw mainError;
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw mainError;
    const data = await res.json().catch(() => null);
    if (!data || !data.ok || typeof data.content !== 'string' || !data.content) throw mainError;
    return data.content;
  }
}

async function fetchFeedXmlMain(fetchUrl, { fetcher = fetch, proxyBase = URL_FETCH_API_URL, token = URL_FETCH_TOKEN, retries = 1, retryDelayMs = 900, timeoutMs = 30000 } = {}) {
  return withRetry(async () => {
    // 応答が返らないまま固まるリクエストを打ち切る (タイムアウトは
    // AbortError になり、再試行対象の TypeError には含めない)。
    // 1件の固まりで全フィードの更新が止まるのを防ぐ。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetcher(proxyUrl(fetchUrl, proxyBase, token), { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || data.error) throw new Error((data && data.error) || 'fetch_failed');
    if (typeof data.content !== 'string' || !data.content) throw new Error('empty_content');
    return data.content;
  }, { retries, retryDelayMs, isRetryable });
}

// --- 直接取得とプロキシの使い分け (取得方式の学習) ---
// 印 (mode) は試す順番のヒントでしかない。どちらの順でも、もう
// 一方へのフォールバックは必ず残す。順番の決定と学習レコードの
// 更新は fetchMode.js の純関数が担い、ここは実行だけを行う。

// ブラウザから直接取得し、XML をテキストで返す。失敗はすべて
// 例外にする (呼び出し側がプロキシへ落とす)。
async function fetchDirectXml(fetchUrl, { fetcher = fetch, directTimeoutMs = DIRECT_FETCH_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), directTimeoutMs);
  let res;
  try {
    res = await fetcher(fetchUrl, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (!text) throw new Error('empty_content');
  return text;
}

// 計画どおりの順で取得し、最初に成功した結果を返す。学習材料
// として、確定した経路 (fetchMode: 'direct' | 'proxy' | null) と
// 直接を試したか (directAttempted) も返す。確定の規則: 直接が
// 成功したら 'direct'、直接が失敗してプロキシが成功したら
// 'proxy'、プロキシを先に試して成功したら直接の可否は分から
// ないため null (印は変えない)。両方失敗したら error を返す。
async function fetchXmlByPlan(fetchUrl, plan, opts) {
  const order = planFetchOrder(plan.mode, plan.probe);
  let directAttempted = false;
  let lastError = null;
  for (const kind of order) {
    try {
      if (kind === 'direct') {
        directAttempted = true;
        const xml = await fetchDirectXml(fetchUrl, opts);
        return { xml, fetchMode: 'direct', directAttempted, error: null };
      }
      const xml = await fetchFeedXml(fetchUrl, opts);
      return { xml, fetchMode: directAttempted ? 'proxy' : null, directAttempted, error: null };
    } catch (e) {
      lastError = e;
    }
  }
  return { xml: null, fetchMode: null, directAttempted, error: lastError || new Error('fetch_failed') };
}

// パースはメインスレッドで走る。大きいフィード (数百件の
// ポッドキャスト等) を単一の同期処理でパースすると実機で秒単位の
// ブロックになり、その間に落ちたタップはパースが終わるまで処理
// されず「ボタンの効きが悪い」体感になる。対策は2段で、パース
// 自体が一定量ごとに制御を返す分割実行版 (parseFeedXmlChunked)
// を使い、さらにパース同士を直列のキューに載せてフィードの合間
// にも制御を返す (入力や描画が合間に処理される)。全体の所要時間
// はほぼ変わらない。
const yieldToMain = () => new Promise((resolve) => { setTimeout(resolve, 0); });
let parseQueue = Promise.resolve();

function parseFeedXmlQueued(xml, feed) {
  const run = parseQueue.then(async () => {
    await yieldToMain();
    return parseFeedXmlChunked(xml, feed);
  });
  // 1件の失敗でキュー全体を止めない。
  parseQueue = run.then(() => {}, () => {});
  return run;
}

// フィード1件を取得してエントリまで変換する。失敗しても投げず、
// { ok: false } で返して呼び出し側がそのフィードをスキップできるようにする。
//
// 前回取り込み済みの内容とバイト単位で同じ XML は、パースしても
// 取り込んでも結果が変わらないため、変換を丸ごと省いて
// { unchanged: true } で返す。大きいポッドキャスト (数MB・数百件)
// の全件パースが更新のたびにメインスレッドを塞ぎ、スクロールや
// タップの効きを悪くしていたのが主因のため。判定は
// opts.contentHashFor(feed) が返す前回の { hash, url } と、今回の
// XML の SHA-256・取得 URL の両方の一致で決める。ハッシュ計算は
// ブラウザ標準の実装 (crypto.subtle) で、自前パーサより桁違いに
// 速い。結果には今回の contentHash を載せ、呼び出し側が取り込みの
// 成功後に保存する。
export async function fetchOneFeed(feed, opts) {
  const fetchUrl = feed.fetchUrl || feed.url;
  // 取得方式の計画。背景更新 (fetchAllFeeds) からは opts.fetchPlanFor
  // が学習状態に基づく計画を返す。単発取得 (先読み・stale の
  // 取り直し) では計画が渡らないため、フィードに載っている
  // サーバーの印だけを使い、印が無ければ従来どおりプロキシのみに
  // する (学習は背景更新の役目に寄せる)。結果には学習材料
  // (fetchMode / directAttempted) を載せ、呼び出し側が記録する。
  const plan = opts && typeof opts.fetchPlanFor === 'function'
    ? opts.fetchPlanFor(feed)
    : (feed.fetchMode ? { mode: feed.fetchMode, probe: false } : null);
  let fetchMode = null;
  let directAttempted = false;
  try {
    let xml;
    if (plan) {
      const attempt = await fetchXmlByPlan(fetchUrl, plan, opts);
      fetchMode = attempt.fetchMode;
      directAttempted = attempt.directAttempted;
      if (!attempt.xml) throw attempt.error;
      xml = attempt.xml;
    } else {
      xml = await fetchFeedXml(fetchUrl, opts);
    }
    const contentHash = await sha256Hex(xml);
    const known = opts && typeof opts.contentHashFor === 'function' ? opts.contentHashFor(feed) : null;
    if (known && known.hash === contentHash && known.url === fetchUrl) {
      return { feed, ok: true, unchanged: true, entries: [], complete: true, contentHash, error: null, fetchMode, directAttempted };
    }
    return { feed, ok: true, unchanged: false, entries: await parseFeedXmlQueued(xml, feed), complete: isCompleteFeedXml(xml), contentHash, error: null, fetchMode, directAttempted };
  } catch (error) {
    // 失敗でも、直接を試した事実は学習側へ返す (再探査の間隔は
    // 試した時刻から数えるため)。
    return { feed, ok: false, entries: [], error, fetchMode: null, directAttempted };
  }
}

// 全フィードを同時実行数の上限つきで取得する。結果は入力順で返す。
export async function fetchAllFeeds(feeds, { concurrency = 6, ...opts } = {}) {
  const list = Array.isArray(feeds) ? feeds : [];
  const results = new Array(list.length);
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const idx = next++;
      results[idx] = await fetchOneFeed(list[idx], opts);
    }
  }
  const workers = [];
  const width = Math.max(1, Math.min(concurrency, list.length));
  for (let i = 0; i < width; i++) workers.push(worker());
  await Promise.all(workers);
  return results;
}
