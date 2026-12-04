// YouTube 音声抽出 (yt-audio) の依頼を、端末から自宅サーバーへ
// 直接出す。以前は reader-gas が毎時巡回 (fetchFeeds) とスター付け
// (set_star) のついでにサーバー側から撃っていたが、GAS の UrlFetch
// 日次上限に達すると巡回ごと止まり、新しい動画の音声が用意でき
// なくなった (2026-12-05 の上限事故)。端末はスター状態と音声URLの
// 有無をローカルで把握しているため、依頼も端末から出す形に作り
// 替えた (サーバー側の発火は reader-gas 側で撤去済み)。
//
// 宛先は GET <ベースURL>/yt-audio/<videoId>、認証は X-Api-Token
// ヘッダー。宛先とトークンは reader-gas の list 応答でオーナー
// セッションにだけ配られ (asset の設定配布と同じ方式)、受け取った
// 設定はメモリにだけ保持する (永続化しない)。以前はビルド時環境
// 変数 (VITE_YT_AUDIO_*) で渡していたが、公開バンドルへ値を埋め
// 込む形になるため、サーバー配布へ作り替えた。設定が無い間
// (読み取り専用・未取得) は依頼自体を省く。応答は読まない
// (fire-and-forget) ため、失敗しても呼び出し側の更新や操作は
// 止めない。
import { getLocalMeta, setLocalMeta } from './localDb.js';
import { youtubeVideoIdFromLink } from './feedAdmin.js';

// list 応答の audioTrigger を検証して保持用の形にする (純関数)。
// 宛先とトークンの両方が揃ったときだけ { baseUrl, token } を返し、
// 欠けていれば null (= 設定なし) を返す。
export function normalizeAudioTriggerConfig(config) {
  if (!config || typeof config !== 'object') return null;
  const baseUrl = String(config.baseUrl || '').trim().replace(/\/+$/, '');
  const token = String(config.token || '').trim();
  if (!baseUrl || !token) return null;
  return { baseUrl, token };
}

// サーバーから配られた設定の保持場所 (メモリのみ)。ページを
// 閉じれば消え、次回の list 応答で受け直す。
let activeConfig = null;

// list 応答を受け取るたびに呼ぶ。応答に設定が含まれなければ
// (読み取り専用など) 設定なしに戻す。
export function setAudioTriggerConfig(config) {
  activeConfig = normalizeAudioTriggerConfig(config);
}

// 現在の設定 (未設定なら null)。
export function audioTriggerConfig() {
  return activeConfig;
}

// 呼び出し側の指定 (テスト等) があればそちらを優先し、無ければ
// 保持中の設定を使う。
function resolveConfig(base, token) {
  return {
    base: base !== undefined ? base : (activeConfig ? activeConfig.baseUrl : ''),
    token: token !== undefined ? token : (activeConfig ? activeConfig.token : ''),
  };
}

// 依頼済みの記録 (meta ストアのキー)。値は { [videoId]: 依頼時刻
// (ミリ秒) }。端末ごとに持つ (複数端末が同じ動画を依頼しても、
// ze 側で重複は吸収される)。
export const AUDIO_TRIGGER_SENT_KEY = 'audioTriggerSentV1';

// 依頼し直すまでの間隔。ze 側の鮮度 (抽出キャッシュ 4時間・
// audio-urls.json の公開 6時間) に合わせ、6時間は再送しない。
export const AUDIO_TRIGGER_REFIRE_MS = 6 * 60 * 60 * 1000;

// 1回の背景更新で依頼する上限 (旧サーバー側の巡回上限と同値)。
export const AUDIO_TRIGGER_MAX_PER_RUN = 200;

// 発火計画 (純関数)。articles は表示用 (articleRecordToView) の
// 配列で、対象は「実効スター付きで、音声URLが無いまたは stale な
// 動画」。依頼済みで間隔が空いていない動画は除き、重複は1件に
// まとめて上限で打ち切る。
export function planAudioTriggers(articles, sentMap, nowMs, { refireMs = AUDIO_TRIGGER_REFIRE_MS, max = AUDIO_TRIGGER_MAX_PER_RUN } = {}) {
  const sent = sentMap && typeof sentMap === 'object' ? sentMap : {};
  const seen = new Set();
  const out = [];
  for (const a of Array.isArray(articles) ? articles : []) {
    if (!a || !a.starred) continue;
    if (a.audioUrl && !a.audioStale) continue;
    const videoId = youtubeVideoIdFromLink(a.link || '');
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);
    const last = Number(sent[videoId]) || 0;
    if (last && nowMs - last < refireMs) continue;
    out.push(videoId);
    if (out.length >= max) break;
  }
  return out;
}

// 依頼済みの記録から、間隔を過ぎた古いエントリを落とす (純関数)。
// 落とした動画は次回の計画で再び対象になる。
export function pruneAudioTriggerSent(sentMap, nowMs, refireMs = AUDIO_TRIGGER_REFIRE_MS) {
  const out = {};
  Object.entries(sentMap && typeof sentMap === 'object' ? sentMap : {}).forEach(([videoId, at]) => {
    const t = Number(at) || 0;
    if (t && nowMs - t < refireMs) out[videoId] = t;
  });
  return out;
}

// 1件分の依頼。成否だけを返す (応答本文は読まない)。宛先・
// トークンが未設定なら何もせず false。通信が固まっても呼び出し
// 側を止めないよう、打ち切りを設ける。
export async function fireAudioTrigger(videoId, { fetcher = fetch, base, token, timeoutMs = 10000 } = {}) {
  const cfg = resolveConfig(base, token);
  if (!cfg.base || !cfg.token || !videoId) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetcher(`${cfg.base}/yt-audio/${encodeURIComponent(videoId)}`, {
      headers: { 'X-Api-Token': cfg.token },
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// 背景更新からの依頼。計画→発火→依頼済みの記録までを行い、
// 例外は投げない。記録は「応答が返った分」だけに付ける: 通信が
// 届かなかった分は次回の更新で出し直す。応答が読めない形で届いた
// 分は、次回の取得で新しい enclosure が付くため対象から外れる。
export async function requestAudioTriggers(articles, {
  fetcher = fetch,
  base,
  token,
  nowMs = Date.now(),
  loadSent = () => getLocalMeta(AUDIO_TRIGGER_SENT_KEY),
  saveSent = (value) => setLocalMeta(AUDIO_TRIGGER_SENT_KEY, value),
} = {}) {
  const cfg = resolveConfig(base, token);
  if (!cfg.base || !cfg.token) return { fired: [] };
  let sent = {};
  try {
    sent = (await loadSent()) || {};
  } catch {
    sent = {};
  }
  const planned = planAudioTriggers(articles, sent, nowMs);
  if (!planned.length) return { fired: [] };
  const results = await Promise.all(
    planned.map((videoId) => fireAudioTrigger(videoId, { fetcher, base: cfg.base, token: cfg.token }))
  );
  const fired = planned.filter((_, i) => results[i]);
  if (fired.length) {
    const next = pruneAudioTriggerSent(sent, nowMs);
    fired.forEach((videoId) => { next[videoId] = nowMs; });
    try {
      await saveSent(next);
    } catch {
      // 記録できなくても依頼は済んでいる (次回また出しうるだけ)。
    }
  }
  return { fired };
}

// スターを付けた直後の即時依頼。間隔の判定はせず、その場で必ず
// 撃つ (利用者の操作への応答)。撃てたら依頼済みの記録も更新し、
// 直後の背景更新で同じ動画を出し直さないようにする。
export async function fireAudioTriggerNow(article, deps = {}) {
  const videoId = youtubeVideoIdFromLink((article && article.link) || '');
  if (!videoId) return false;
  const ok = await fireAudioTrigger(videoId, deps);
  if (ok) {
    const nowMs = deps.nowMs || Date.now();
    const loadSent = deps.loadSent || (() => getLocalMeta(AUDIO_TRIGGER_SENT_KEY));
    const saveSent = deps.saveSent || ((value) => setLocalMeta(AUDIO_TRIGGER_SENT_KEY, value));
    try {
      const next = pruneAudioTriggerSent((await loadSent()) || {}, nowMs);
      next[videoId] = nowMs;
      await saveSent(next);
    } catch {
      // 記録は補助。失敗しても依頼は済んでいる。
    }
  }
  return ok;
}
