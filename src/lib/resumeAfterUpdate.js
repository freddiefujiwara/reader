// 「アプリを最新版に更新」したあとにプレイヤーを復元するための
// 記録 ({ episodeId, position, wasPlaying, savedAt, queueIds,
// playedIds, historyIds }) の端末ローカル保存。更新はページ全体
// の読み直しで、そのままではプレイヤーが空に戻ってしまうため、
// 更新ボタンからの遷移の直前にだけ書き、次の起動で一度だけ読ん
// で消す (take)。通常の起動では書かれないので、記録があればそれ
// は更新からの戻りである。
// queueIds / playedIds / historyIds は、復元時に再生キュー・
// ラウンドの再生済み・再生履歴も更新前の状態へ戻すための ID 列。
// キューが復元曲1件だけだと、全体繰り返しでは同じ曲を繰り返し
// てしまう (2026-12-02 の実機障害)。旧形式の記録 (ID 列が無い)
// でも読み戻せるよう、正規化では欠けた列を空配列にする。
// 本番とステージングで localStorage キーを分ける (セッションと
// 同じ環境分け。混線の再発防止)。
import { isStagingBuild } from '../staging-banner.js';

export function resumeAfterUpdateKey(env) {
  return isStagingBuild(env) ? 'reader:resume-after-update:v1:staging' : 'reader:resume-after-update:v1';
}

function sanePosition(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

// ID 列の正規化。配列でないものは空配列にし、文字列でない要素と
// 重複は落とす (順序は保つ)。保存・読み戻しの両方で通し、手で
// 書き換えられた値や旧形式の記録でも壊れないようにする。
function saneIdList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const v of value) {
    if (typeof v !== 'string' || !v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

export function saveResumeAfterUpdate(record, storage = localStorage, env) {
  if (!record || !record.episodeId) return;
  try {
    storage.setItem(
      resumeAfterUpdateKey(env),
      JSON.stringify({
        episodeId: record.episodeId,
        position: sanePosition(record.position),
        wasPlaying: record.wasPlaying === true,
        savedAt: Number.isFinite(record.savedAt) ? record.savedAt : Date.now(),
        queueIds: saneIdList(record.queueIds),
        playedIds: saneIdList(record.playedIds),
        historyIds: saneIdList(record.historyIds),
      })
    );
  } catch {
    // 保存できなくても、更新自体はそのまま進める。
  }
}

export function loadResumeAfterUpdate(storage = localStorage, env) {
  try {
    const raw = storage.getItem(resumeAfterUpdateKey(env));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.episodeId) return null;
    return {
      episodeId: parsed.episodeId,
      position: sanePosition(parsed.position),
      wasPlaying: parsed.wasPlaying === true,
      savedAt: Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0,
      queueIds: saneIdList(parsed.queueIds),
      playedIds: saneIdList(parsed.playedIds),
      historyIds: saneIdList(parsed.historyIds),
    };
  } catch {
    return null;
  }
}

export function clearResumeAfterUpdate(storage = localStorage, env) {
  try {
    storage.removeItem(resumeAfterUpdateKey(env));
  } catch {
    // 消せなくても致命的ではない。
  }
}

// 読んで消す。復元は一度きりにするための取得経路。
export function takeResumeAfterUpdate(storage = localStorage, env) {
  const record = loadResumeAfterUpdate(storage, env);
  if (record) clearResumeAfterUpdate(storage, env);
  return record;
}
