// アプリ切り替えシートの並び順。ローカルファースト:
// 並び替えはまず端末の IndexedDB (meta ストア) に即保存して
// シートへ即反映し、サーバーへは既読同期 (readSync) と同じ
// タイミングで相乗りして送る。送信失敗・オフラインでも dirty の
// まま残り、次回の同期で送り直される。他端末は list 応答と
// 既読同期の応答でサーバーの順番を受け取る。競合は updated_at の
// 最終書き込み優先 (既読と同じ) で、ローカルが新しい間は
// サーバー値で上書きしない。
import { getLocalMeta, setLocalMeta } from './localDb.js';

export const APP_ORDER_META_KEY = 'appSwitcherOrderV1';

// 保存形 { order: [id...], updated_at: ISO, dirty: bool } の検証・
// 正規化 (純関数)。形が違うものは null。
export function normalizeAppOrderState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.order)) return null;
  const order = [];
  const seen = new Set();
  for (const id of raw.order) {
    if (typeof id !== 'string' || !id || id.length > 64 || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  const updatedMs = Date.parse(typeof raw.updated_at === 'string' ? raw.updated_at : '');
  if (!Number.isFinite(updatedMs)) return null;
  return {
    order,
    updated_at: new Date(updatedMs).toISOString(),
    dirty: raw.dirty === true,
  };
}

// サーバー値とローカル値の勝敗 (純関数)。サーバーの方が新しい
// ときだけサーバー値を採用し (dirty は落ちる)、同点・ローカルが
// 新しいときはローカルを守る。どちらも無ければ null。
export function mergeAppOrderState(local, server) {
  const l = normalizeAppOrderState(local);
  const s = normalizeAppOrderState(server);
  if (!s) return l;
  if (!l || s.updated_at > l.updated_at) return { ...s, dirty: false };
  return l;
}

export async function loadAppOrderState() {
  try {
    return normalizeAppOrderState(await getLocalMeta(APP_ORDER_META_KEY));
  } catch {
    return null;
  }
}

// 並び替え・リセットの即時保存。dirty を立てて次回同期で送る。
export async function saveLocalAppOrder(order, nowIso = new Date().toISOString()) {
  const state = normalizeAppOrderState({ order, updated_at: nowIso, dirty: true });
  if (!state) return null;
  await setLocalMeta(APP_ORDER_META_KEY, state);
  return state;
}

// サーバー値 (list 応答・既読同期応答) の取り込み。勝った側を
// 保存して返す。ローカルが勝った場合は何も書かない。
export async function applyServerAppOrder(server) {
  const local = await loadAppOrderState();
  const merged = mergeAppOrderState(local, server);
  if (merged && merged !== local) await setLocalMeta(APP_ORDER_META_KEY, merged);
  return merged;
}

// 送信が受理された分の dirty を落とす。送信中に新しい並び替えが
// あったら (updated_at が違う) そちらは dirty のまま残す。
export async function markAppOrderSynced(sent) {
  const s = normalizeAppOrderState(sent);
  if (!s) return loadAppOrderState();
  const local = await loadAppOrderState();
  if (local && local.dirty && local.updated_at === s.updated_at) {
    const next = { ...local, dirty: false };
    await setLocalMeta(APP_ORDER_META_KEY, next);
    return next;
  }
  return local;
}
