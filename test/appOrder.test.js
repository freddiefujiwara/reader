// アプリ並び順のローカルファースト保存と競合解決のテスト。
// - 並び替えは端末へ即保存され dirty が立つ。
// - サーバー値が新しいときだけ取り込み、ローカルが新しい間は守る。
// - 送信受理で dirty が落ち、送信中の新しい変更は残る。
// - 既読同期に相乗りして送られ、応答のサーバー値が取り込まれる。
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  applyServerAppOrder,
  loadAppOrderState,
  markAppOrderSynced,
  mergeAppOrderState,
  normalizeAppOrderState,
  saveLocalAppOrder,
} from '../src/lib/appOrder.js';
import { createReadSync } from '../src/lib/readSync.js';
import { setLocalMeta } from '../src/lib/localDb.js';
import { APP_ORDER_META_KEY } from '../src/lib/appOrder.js';

const T1 = '2026-12-22T00:00:00.000Z';
const T2 = '2026-12-22T01:00:00.000Z';
const T3 = '2026-12-22T02:00:00.000Z';

beforeEach(async () => {
  await setLocalMeta(APP_ORDER_META_KEY, null);
});

describe('normalize / merge', () => {
  it('形が違うものは null、重複は落とす', () => {
    expect(normalizeAppOrderState(null)).toBeNull();
    expect(normalizeAppOrderState({ order: 'ai', updated_at: T1 })).toBeNull();
    expect(normalizeAppOrderState({ order: ['ai'], updated_at: 'x' })).toBeNull();
    expect(normalizeAppOrderState({ order: ['ai', 'ai', 3], updated_at: T1 }))
      .toEqual({ order: ['ai'], updated_at: T1, dirty: false });
  });
  it('サーバーが新しいときだけ採用し、ローカルが新しい・同点では守る', () => {
    const local = { order: ['ai'], updated_at: T2, dirty: true };
    expect(mergeAppOrderState(local, { order: ['blog'], updated_at: T3 }))
      .toEqual({ order: ['blog'], updated_at: T3, dirty: false });
    expect(mergeAppOrderState(local, { order: ['blog'], updated_at: T1 })).toEqual(local);
    expect(mergeAppOrderState(local, { order: ['blog'], updated_at: T2 })).toEqual(local);
    expect(mergeAppOrderState(null, { order: ['blog'], updated_at: T1 }))
      .toEqual({ order: ['blog'], updated_at: T1, dirty: false });
  });
});

describe('ローカル保存と取り込み', () => {
  it('即保存で dirty が立ち、古いサーバー値では上書きされない', async () => {
    await saveLocalAppOrder(['whiteboard', 'ai'], T2);
    expect(await loadAppOrderState())
      .toEqual({ order: ['whiteboard', 'ai'], updated_at: T2, dirty: true });
    const merged = await applyServerAppOrder({ order: ['blog'], updated_at: T1 });
    expect(merged.order).toEqual(['whiteboard', 'ai']);
    expect((await loadAppOrderState()).dirty).toBe(true);
  });
  it('新しいサーバー値を取り込むと dirty が落ちる', async () => {
    await saveLocalAppOrder(['ai'], T1);
    await applyServerAppOrder({ order: ['blog'], updated_at: T2 });
    expect(await loadAppOrderState())
      .toEqual({ order: ['blog'], updated_at: T2, dirty: false });
  });
  it('送信受理で dirty が落ち、送信中の新しい変更は残る', async () => {
    await saveLocalAppOrder(['ai'], T1);
    await markAppOrderSynced({ order: ['ai'], updated_at: T1 });
    expect((await loadAppOrderState()).dirty).toBe(false);
    await saveLocalAppOrder(['blog'], T3);
    await markAppOrderSynced({ order: ['ai'], updated_at: T1 });
    expect(await loadAppOrderState())
      .toEqual({ order: ['blog'], updated_at: T3, dirty: true });
  });
});

describe('既読同期への相乗り', () => {
  it('dirty な並び順を送り、応答の現在値で dirty を落とす', async () => {
    await saveLocalAppOrder(['whiteboard', 'ai'], T2);
    const sent = [];
    const sync = createReadSync({
      enabled: () => true,
      send: async (payload) => {
        sent.push(payload);
        return {
          ok: true, states: [], watermark: T3, full: false,
          appSwitcherOrder: { order: ['whiteboard', 'ai'], updated_at: T2 },
        };
      },
    });
    const res = await sync.syncNow();
    expect(res.ok).toBe(true);
    expect(sent[0].appSwitcherOrder).toEqual({ order: ['whiteboard', 'ai'], updated_at: T2 });
    expect((await loadAppOrderState()).dirty).toBe(false);
  });
  it('送信失敗では dirty が残り、次回に送り直される', async () => {
    await saveLocalAppOrder(['ai'], T1);
    let calls = 0;
    const sync = createReadSync({
      enabled: () => true,
      send: async () => {
        calls += 1;
        if (calls === 1) throw new Error('offline');
        return {
          ok: true, states: [], watermark: T3, full: false,
          appSwitcherOrder: { order: ['ai'], updated_at: T1 },
        };
      },
    });
    expect((await sync.syncNow()).ok).toBe(false);
    expect((await loadAppOrderState()).dirty).toBe(true);
    expect((await sync.syncNow()).ok).toBe(true);
    expect((await loadAppOrderState()).dirty).toBe(false);
  });
  it('他端末の新しい順番を応答から取り込む', async () => {
    await saveLocalAppOrder(['ai'], T1);
    await markAppOrderSynced({ order: ['ai'], updated_at: T1 });
    const seen = [];
    const sync = createReadSync({
      enabled: () => true,
      onAppOrder: (state) => seen.push(state),
      send: async () => ({
        ok: true, states: [], watermark: T3, full: false,
        appSwitcherOrder: { order: ['blog', 'ai'], updated_at: T2 },
      }),
    });
    await sync.syncNow();
    expect((await loadAppOrderState()).order).toEqual(['blog', 'ai']);
    expect(seen.at(-1).order).toEqual(['blog', 'ai']);
  });
});
