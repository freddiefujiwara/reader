// 既読同期 (複数デバイス間) の取りまとめ。設計は
// DESIGN-read-sync.md。送信 (send) と有効判定 (enabled) を注入する
// 形にし、永続化 (outbox・保留・透かし) と適用は localDb 側の関数へ
// 寄せる。
// 視聴ログ (eventLog) と違い、送れなかった変更は捨てない: outbox に
// 残り、次回の同期で送り直される。同期の失敗は呼び出し側へ投げず、
// { ok: false } を返す (背景更新や画面操作を止めないため)。
import {
  READ_SYNC_PUSH_MAX,
  applyPulledReadStates,
  dropReadSyncChanges,
  loadReadSyncOutbox,
  loadReadSyncWatermark,
  saveReadSyncOutbox,
  saveReadSyncWatermark,
  seedReadSyncOutboxIfNeeded,
} from './localDb.js';

// 送信する変更のまとまり (純関数)。outbox は変更順 (古い順) に
// 並んでいるので、先頭から上限件数を取る。残りは次回に回る。
export function buildPushBatch(outbox, max = READ_SYNC_PUSH_MAX) {
  const list = Array.isArray(outbox) ? outbox : [];
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 0;
  return list.slice(0, limit);
}

// 既読同期の実行体。send は ({ changes, since }) => Promise<応答>
// (応答は { ok, states, watermark, full })、enabled は同期してよい
// 状態か (オーナーセッションがあるか) を返す関数。
export function createReadSync({
  send,
  enabled,
  scheduleDelayMs = 10_000,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  let running = null;
  let timer = null;

  async function syncNow() {
    if (typeof enabled === 'function' && !enabled()) return { ok: false, skipped: true };
    if (typeof send !== 'function') return { ok: false, skipped: true };
    // 実行中の同期があれば、それに相乗りする (多重実行防止)。
    if (running) return running;
    running = (async () => {
      try {
        // 初回だけ、この端末の既読を outbox へ積む (種まき)。
        await seedReadSyncOutboxIfNeeded();
        const batch = buildPushBatch(await loadReadSyncOutbox());
        const since = await loadReadSyncWatermark();
        const res = await send({ changes: batch, since });
        if (!res || res.ok !== true) throw new Error('read_sync_failed');
        // 送信できた分だけ outbox から落とす。送信中に積まれた
        // 新しい変更は updated_at が違うので残る (dropReadSyncChanges)。
        if (batch.length) {
          await saveReadSyncOutbox(dropReadSyncChanges(await loadReadSyncOutbox(), batch));
        }
        // 他端末の変更を適用する。適用した分は outbox へ積まない
        // (localDb 側で担保)。
        await applyPulledReadStates(
          Array.isArray(res.states) ? res.states : [],
          { full: !!res.full }
        );
        if (typeof res.watermark === 'string' && res.watermark) {
          await saveReadSyncWatermark(res.watermark);
        }
        return { ok: true };
      } catch {
        // 失敗したら outbox と透かしはそのまま残す (次回に回る)。
        return { ok: false };
      } finally {
        running = null;
      }
    })();
    return running;
  }

  // 変更直後の同期を予約する。連続した変更は1回にまとめる
  // (タイマーを張り直す)。実際の送信は syncNow の有効判定に従う。
  function schedule() {
    if (timer !== null) clearTimeoutFn(timer);
    timer = setTimeoutFn(() => {
      timer = null;
      syncNow();
    }, scheduleDelayMs);
  }

  return { syncNow, schedule };
}
