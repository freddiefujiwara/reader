// フィードの取得方式 (直接 / プロキシ) の学習に関する純関数群。
// 印 (mode) は「次に試す順番のヒント」でしかない。どちらの順でも
// もう一方へのフォールバックは必ず残す (feedFetch.js 側の責務)。
// 直接の失敗は CORS で弾かれたのか回線が切れたのかを区別できない
// ため、印を絶対視すると一時的な失敗で正しい経路まで捨ててしまう。
// 学習レコードは { mode: 'direct'|'proxy'|'', lastDirectAt: ISO
// 文字列 } で、保持は呼び出し側 (App.vue + localDb の meta) が担い、
// 正本はサーバー (feeds シートの fetch_mode) に置く。

// 直接取得のタイムアウト。プロキシ (30秒) より短くし、直接が
// 固まったときにフォールバックまでの待ちを抑える。CORS で
// 弾かれる場合は即座に失敗するため、通常経路の邪魔にはならない。
export const DIRECT_FETCH_TIMEOUT_MS = 15000;

// 'proxy' 印のフィードが直接を再探査するまでの間隔。相手側が
// CORS の許可を後から付けることがあるため、印を固定せず、
// 前回の直接試行からこの時間以上空いたら1回だけ直接を先に試す。
export const FETCH_MODE_REPROBE_MS = 24 * 60 * 60 * 1000;

// 試す順番を決める。mode が 'proxy' で再探査でもないときだけ
// プロキシを先にし、それ以外は直接を先にする。
export function planFetchOrder(mode, probe = false) {
  return mode === 'proxy' && !probe ? ['proxy', 'direct'] : ['direct', 'proxy'];
}

// 学習レコードから今回の計画を決める。'proxy' 印で前回の直接
// 試行から再探査間隔以上が空いていれば、今回は直接を先に試す
// (probe)。
export function fetchPlanForRecord(record, nowMs) {
  const mode = record && (record.mode === 'direct' || record.mode === 'proxy') ? record.mode : '';
  const last = record ? Date.parse(record.lastDirectAt || '') : NaN;
  const probe = mode === 'proxy' && (!Number.isFinite(last) || nowMs - last >= FETCH_MODE_REPROBE_MS);
  return { mode, probe };
}

// 取得結果 (fetchOneFeed の結果の fetchMode / directAttempted) を
// 学習レコードへ反映する。直接を試したらその時刻を残し (再探査
// の間隔はここから数える)、経路が確定したら印を更新する。
// 確定しなかった結果 (fetchMode が null) では印を変えない。
export function applyFetchOutcome(record, result, nowIso) {
  const prev = record || {};
  const next = {
    mode: prev.mode === 'direct' || prev.mode === 'proxy' ? prev.mode : '',
    lastDirectAt: typeof prev.lastDirectAt === 'string' ? prev.lastDirectAt : '',
  };
  if (result && result.directAttempted) next.lastDirectAt = nowIso;
  if (result && (result.fetchMode === 'direct' || result.fetchMode === 'proxy')) next.mode = result.fetchMode;
  return next;
}
