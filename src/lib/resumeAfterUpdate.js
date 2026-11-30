// 「アプリを最新版に更新」したあとにプレイヤーを復元するための
// 記録 ({ episodeId, position, wasPlaying, savedAt }) の端末ローカル
// 保存。更新はページ全体の読み直しで、そのままではプレイヤーが
// 空に戻ってしまうため、更新ボタンからの遷移の直前にだけ書き、
// 次の起動で一度だけ読んで消す (take)。通常の起動では書かれない
// ので、記録があればそれは更新からの戻りである。
// 本番とステージングで localStorage キーを分ける (セッションと
// 同じ環境分け。混線の再発防止)。
import { isStagingBuild } from '../staging-banner.js';

export function resumeAfterUpdateKey(env) {
  return isStagingBuild(env) ? 'reader:resume-after-update:v1:staging' : 'reader:resume-after-update:v1';
}

function sanePosition(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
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
