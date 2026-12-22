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
import {
  applyServerAppOrder,
  loadAppOrderState,
  markAppOrderSynced,
} from './appOrder.js';

// サーバーが1回の pull で返す件数の目安 (reader-gas の
// READ_SYNC_MAX_PULL と揃える)。同一受信時刻のまとまりを切らない
// ため、実際の応答はこれを超えることがある。これ以上の件数が
// 返ったら、続きがあるかもしれないので次ページも取りに行く。
export const READ_SYNC_PULL_PAGE_SIZE = 5000;

// 1回の syncNow で送受信を繰り返す最大回数。1回で push 200件・
// pull 5000件以上進むため、通常の遅れはこの範囲で追いつく。
// 上限に達したら進捗を保存したまま終え、残りは次回に回す。
export const READ_SYNC_MAX_ROUNDS = 100;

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
  onAppOrder = null,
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
        // push の上限 (200件) と pull のページ (5000件目安) を
        // 超えた分も、1回の同期で追いつくまで続けて送受信する。
        // 各回で outbox と透かしを保存するため、途中で失敗しても
        // 済んだ分の進捗は失われない。
        for (let round = 0; round < READ_SYNC_MAX_ROUNDS; round += 1) {
          const batch = buildPushBatch(await loadReadSyncOutbox());
          const since = await loadReadSyncWatermark();
          // アプリ並び順の未送信分 (dirty) も同じリクエストで送る。
          // 送るのは最初のラウンドだけ (応答で受理が分かる)。
          const orderState = round === 0 ? await loadAppOrderState() : null;
          const sentOrder = orderState?.dirty
            ? { order: orderState.order, updated_at: orderState.updated_at }
            : null;
          const res = await send({ changes: batch, since, appSwitcherOrder: sentOrder });
          if (!res || res.ok !== true) throw new Error('read_sync_failed');
          // 送信できた分だけ outbox から落とす。送信中に積まれた
          // 新しい変更は updated_at が違うので残る (dropReadSyncChanges)。
          if (batch.length) {
            await saveReadSyncOutbox(dropReadSyncChanges(await loadReadSyncOutbox(), batch));
          }
          // 他端末の変更を適用する。適用した分は outbox へ積まない
          // (localDb 側で担保)。full の保留作り直しは最初の
          // ページだけで行い、後続ページの保留を消さない。
          const states = Array.isArray(res.states) ? res.states : [];
          await applyPulledReadStates(states, { full: round === 0 && !!res.full });
          const watermark = typeof res.watermark === 'string' ? res.watermark : '';
          if (watermark) await saveReadSyncWatermark(watermark);
          // アプリ並び順: サーバー値が新しければ取り込み、送った分が
          // 受理されていれば dirty を落とす。失敗しても既読同期の
          // 成否には影響させない (dirty のまま次回に回る)。
          if (round === 0) {
            try {
              let merged = null;
              if (res.appSwitcherOrder) merged = await applyServerAppOrder(res.appSwitcherOrder);
              if (sentOrder && res.appSwitcherOrder
                && res.appSwitcherOrder.updated_at >= sentOrder.updated_at) {
                merged = await markAppOrderSynced(sentOrder);
              }
              if (merged && typeof onAppOrder === 'function') onAppOrder(merged);
            } catch { /* 次回の同期で送り直す */ }
          }
          const outboxLeft = (await loadReadSyncOutbox()).length;
          const pullMayContinue = states.length >= READ_SYNC_PULL_PAGE_SIZE;
          if (!outboxLeft && !pullMayContinue) return { ok: true };
          // 透かしが進まず、送る分も無いのに続きがある形は
          // サーバー側の異常。同じページを繰り返し取らないよう止める。
          if (!outboxLeft && pullMayContinue && (!watermark || watermark === since)) {
            return { ok: false };
          }
        }
        return { ok: true };
      } catch {
        // 失敗したら未送信の outbox と未到達の透かしはそのまま
        // 残す (済んだ回の進捗は保存済み。次回に回る)。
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
