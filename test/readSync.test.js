// 既読同期 (複数デバイス間) のテスト。設計は DESIGN-read-sync.md。
// 固定したい振る舞い:
// - 利用者の操作による既読変更だけが outbox (送信待ち) に積まれ、
//   同じ記事の変更は最新の1件に畳まれる。
// - pull で受けた状態は、ローカルの状態変更時刻より新しい場合だけ
//   適用される (LWW、双方向)。適用した分は outbox に積まれない。
// - 端末に無い記事の状態は保留マップへ置かれ、取り込み時に初期
//   状態として使われて消費される。墓標と保留が両方あれば新しい方。
// - 初回の同期では、この端末の既読が種まきとして outbox に積まれる
//   (1回だけ)。
// - 同期の失敗では outbox と透かしが残り、成功で送信分だけ落ちる。
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  READ_SYNC_SEEDED_KEY,
  READ_SYNC_WATERMARK_KEY,
  applyPulledReadStates,
  deleteLocalArticles,
  deleteLocalTombstones,
  dropReadSyncChanges,
  enqueueReadSyncChanges,
  foldReadSyncChanges,
  getLocalMeta,
  ingestFeedArticles,
  initialReadState,
  loadLocalArticles,
  loadLocalTombstones,
  loadReadSyncOutbox,
  loadReadSyncPending,
  loadReadSyncWatermark,
  markLocalArticlesRead,
  planPulledReadStates,
  putLocalArticles,
  putLocalTombstones,
  saveReadSyncOutbox,
  saveReadSyncPending,
  saveReadSyncWatermark,
  seedReadSyncOutboxIfNeeded,
  setLocalArticleRead,
  setLocalMeta,
} from '../src/lib/localDb.js';
import { READ_SYNC_PULL_PAGE_SIZE, buildPushBatch, createReadSync } from '../src/lib/readSync.js';
import { articleId } from '../src/lib/articleId.js';

const T1 = '2026-11-20T00:00:00.000Z';
const T2 = '2026-11-25T00:00:00.000Z';
const T3 = '2026-12-01T00:00:00.000Z';

const rec = (id, extra = {}) => ({
  id, feed_id: 'nhk', title: id, link: `https://example.com/${id}`,
  published_at: '2026-11-13T00:00:00.000Z', fetched_at: '2026-11-14T00:00:00.000Z',
  summary: '', author: '', is_read: false, read_at: '',
  ...extra,
});

async function resetSyncState() {
  const all = await loadLocalArticles();
  if (all.length) await deleteLocalArticles(all.map((a) => a.id));
  const tombs = await loadLocalTombstones();
  if (tombs.length) await deleteLocalTombstones(tombs.map((t) => t.id));
  await saveReadSyncOutbox([]);
  await saveReadSyncPending({});
  await saveReadSyncWatermark('');
  await setLocalMeta(READ_SYNC_SEEDED_KEY, false);
}

beforeEach(resetSyncState);

describe('outbox の蓄積 (利用者の操作による変更だけ)', () => {
  it('setLocalArticleRead で状態と state_at が変わり、outbox に積まれる', async () => {
    await putLocalArticles([rec('ob-1')]);
    await setLocalArticleRead('ob-1', true, T1);
    const row = (await loadLocalArticles()).find((a) => a.id === 'ob-1');
    expect(row.is_read).toBe(true);
    expect(row.read_at).toBe(T1);
    expect(row.state_at).toBe(T1);
    expect(await loadReadSyncOutbox()).toEqual([
      { article_id: 'ob-1', is_read: true, updated_at: T1 },
    ]);
  });

  it('既読→未読→既読と切り替えても、outbox は最新の1件に畳まれる', async () => {
    await putLocalArticles([rec('ob-2')]);
    await setLocalArticleRead('ob-2', true, T1);
    await setLocalArticleRead('ob-2', false, T2);
    await setLocalArticleRead('ob-2', true, T3);
    expect(await loadReadSyncOutbox()).toEqual([
      { article_id: 'ob-2', is_read: true, updated_at: T3 },
    ]);
    const row = (await loadLocalArticles()).find((a) => a.id === 'ob-2');
    expect(row.state_at).toBe(T3);
  });

  it('状態が変わらない切り替えと、対象が無い切り替えは outbox に積まれない', async () => {
    await putLocalArticles([rec('ob-3', { is_read: true, read_at: T1, state_at: T1 })]);
    await setLocalArticleRead('ob-3', true, T2);
    await setLocalArticleRead('no-such-article', true, T2);
    expect(await loadReadSyncOutbox()).toEqual([]);
  });

  it('markLocalArticlesRead は実際に既読化できた分だけ state_at と outbox を付ける', async () => {
    await putLocalArticles([
      rec('ob-4'),
      rec('ob-5'),
      rec('ob-6', { is_read: true, read_at: T1, state_at: T1 }),
    ]);
    await markLocalArticlesRead(['ob-4', 'ob-5', 'ob-6'], T2);
    const rows = await loadLocalArticles();
    expect(rows.find((a) => a.id === 'ob-4').state_at).toBe(T2);
    expect(rows.find((a) => a.id === 'ob-5').state_at).toBe(T2);
    // 既に既読だった記事は read_at / state_at ともに保たれる。
    const already = rows.find((a) => a.id === 'ob-6');
    expect(already.read_at).toBe(T1);
    expect(already.state_at).toBe(T1);
    expect(await loadReadSyncOutbox()).toEqual([
      { article_id: 'ob-4', is_read: true, updated_at: T2 },
      { article_id: 'ob-5', is_read: true, updated_at: T2 },
    ]);
  });
});

describe('純関数 (畳み込み・送信分の除去・バッチ)', () => {
  it('foldReadSyncChanges は同じ記事を最新に畳み、時刻の無い変更を落とす', () => {
    const folded = foldReadSyncChanges(
      [{ article_id: 'a', is_read: true, updated_at: T1 }],
      [
        { article_id: 'b', is_read: true, updated_at: T1 },
        { article_id: 'a', is_read: false, updated_at: T2 },
        { article_id: 'c', is_read: true, updated_at: '' },
        { article_id: '', is_read: true, updated_at: T1 },
        null,
      ]
    );
    expect(folded).toEqual([
      { article_id: 'b', is_read: true, updated_at: T1 },
      { article_id: 'a', is_read: false, updated_at: T2 },
    ]);
  });

  it('dropReadSyncChanges は送信した分だけを落とし、送信中の新しい変更を残す', () => {
    const outbox = [
      { article_id: 'a', is_read: false, updated_at: T2 },
      { article_id: 'b', is_read: true, updated_at: T1 },
    ];
    const dropped = dropReadSyncChanges(outbox, [
      { article_id: 'a', is_read: true, updated_at: T1 },
      { article_id: 'b', is_read: true, updated_at: T1 },
    ]);
    expect(dropped).toEqual([{ article_id: 'a', is_read: false, updated_at: T2 }]);
  });

  it('buildPushBatch は古い順に上限件数まで取る', () => {
    const outbox = Array.from({ length: 250 }, (_, i) => ({
      article_id: `a-${i}`, is_read: true, updated_at: T1,
    }));
    const batch = buildPushBatch(outbox);
    expect(batch.length).toBe(200);
    expect(batch[0].article_id).toBe('a-0');
    expect(batch[199].article_id).toBe('a-199');
    expect(buildPushBatch(outbox, 3).map((c) => c.article_id)).toEqual(['a-0', 'a-1', 'a-2']);
  });
});

describe('初期状態の決定 (initialReadState)', () => {
  it('墓標だけなら既読で、時刻は墓標の read_at', () => {
    expect(initialReadState({
      tomb: { read_at: T1 }, pend: null, guardRead: false, fetchedAtIso: T3,
    })).toEqual({ is_read: true, read_at: T1, state_at: T1 });
  });

  it('保留だけなら保留の状態と時刻を採る (未読もありうる)', () => {
    expect(initialReadState({
      tomb: null, pend: { is_read: false, updated_at: T2 }, guardRead: true, fetchedAtIso: T3,
    })).toEqual({ is_read: false, read_at: '', state_at: T2 });
  });

  it('墓標と保留が両方あれば、新しい方を採る', () => {
    expect(initialReadState({
      tomb: { read_at: T1 }, pend: { is_read: false, updated_at: T2 }, guardRead: false, fetchedAtIso: T3,
    })).toEqual({ is_read: false, read_at: '', state_at: T2 });
    expect(initialReadState({
      tomb: { read_at: T3 }, pend: { is_read: true, updated_at: T2 }, guardRead: false, fetchedAtIso: T1,
    })).toEqual({ is_read: true, read_at: T3, state_at: T3 });
  });

  it('どちらも無ければガードに従い、state_at は生成時刻', () => {
    expect(initialReadState({
      tomb: null, pend: null, guardRead: true, fetchedAtIso: T2,
    })).toEqual({ is_read: true, read_at: T2, state_at: T2 });
    expect(initialReadState({
      tomb: null, pend: null, guardRead: false, fetchedAtIso: T2,
    })).toEqual({ is_read: false, read_at: '', state_at: T2 });
  });
});

describe('pull の適用計画 (planPulledReadStates)', () => {
  it('既存レコードには新しい状態だけが適用される', () => {
    const records = [rec('p-1', { is_read: true, read_at: T2, state_at: T2 })];
    const plan = planPulledReadStates(records, {}, [
      { article_id: 'p-1', is_read: false, updated_at: T1 },
    ]);
    expect(plan.puts).toEqual([]);
    const plan2 = planPulledReadStates(records, {}, [
      { article_id: 'p-1', is_read: false, updated_at: T3 },
    ]);
    expect(plan2.puts.length).toBe(1);
    expect(plan2.puts[0].is_read).toBe(false);
    expect(plan2.puts[0].read_at).toBe('');
    expect(plan2.puts[0].state_at).toBe(T3);
  });

  it('レコードが無い記事は保留へ行き、full では保留が作り直される', () => {
    const plan = planPulledReadStates([], { 'old-1': { is_read: true, updated_at: T1 } }, [
      { article_id: 'p-2', is_read: true, updated_at: T2 },
    ]);
    expect(plan.pending).toEqual({
      'old-1': { is_read: true, updated_at: T1 },
      'p-2': { is_read: true, updated_at: T2 },
    });
    const full = planPulledReadStates([], plan.pending, [
      { article_id: 'p-3', is_read: false, updated_at: T3 },
    ], { full: true });
    expect(full.pending).toEqual({ 'p-3': { is_read: false, updated_at: T3 } });
  });
});

describe('pull の適用 (DB)', () => {
  it('新しい既読が適用され、outbox には積まれない (エコー防止)', async () => {
    await putLocalArticles([rec('ap-1')]);
    await applyPulledReadStates([{ article_id: 'ap-1', is_read: true, updated_at: T2 }]);
    const row = (await loadLocalArticles()).find((a) => a.id === 'ap-1');
    expect(row.is_read).toBe(true);
    expect(row.read_at).toBe(T2);
    expect(row.state_at).toBe(T2);
    expect(await loadReadSyncOutbox()).toEqual([]);
  });

  it('未読に戻す変更も、新しければ伝わる', async () => {
    await putLocalArticles([rec('ap-2', { is_read: true, read_at: T1, state_at: T1 })]);
    await applyPulledReadStates([{ article_id: 'ap-2', is_read: false, updated_at: T2 }]);
    const row = (await loadLocalArticles()).find((a) => a.id === 'ap-2');
    expect(row.is_read).toBe(false);
    expect(row.read_at).toBe('');
    expect(row.state_at).toBe(T2);
  });

  it('古い状態では上書きしない', async () => {
    await putLocalArticles([rec('ap-3', { is_read: true, read_at: T2, state_at: T2 })]);
    await applyPulledReadStates([{ article_id: 'ap-3', is_read: false, updated_at: T1 }]);
    const row = (await loadLocalArticles()).find((a) => a.id === 'ap-3');
    expect(row.is_read).toBe(true);
    expect(row.read_at).toBe(T2);
  });

  it('端末に無い記事は保留へ入り、取り込みで初期状態になり消費される', async () => {
    const FEED = { id: 'sync-feed', title: 'Sync' };
    const id = await articleId(FEED.id, 'g1');
    await applyPulledReadStates([{ article_id: id, is_read: true, updated_at: T2 }]);
    expect(await loadReadSyncPending()).toEqual({
      [id]: { is_read: true, updated_at: T2 },
    });
    await ingestFeedArticles(FEED, [{
      guid: 'g1', title: 'title-g1', link: 'https://example.com/g1',
      publishedAt: '2026-11-30T00:00:00.000Z', summary: '', author: '',
    }], T3, null);
    const row = (await loadLocalArticles()).find((a) => a.id === id);
    expect(row.is_read).toBe(true);
    expect(row.read_at).toBe(T2);
    expect(row.state_at).toBe(T2);
    expect(await loadReadSyncPending()).toEqual({});
    // 取り込みで作られた状態は outbox に積まれない。
    expect(await loadReadSyncOutbox()).toEqual([]);
  });

  it('墓標より新しい保留 (未読) があれば、取り込みでは未読で作られる', async () => {
    const FEED = { id: 'sync-feed', title: 'Sync' };
    const id = await articleId(FEED.id, 'g2');
    await putLocalTombstones([{ id, feed_id: FEED.id, read_at: T1, pruned_at: T2 }]);
    await saveReadSyncPending({ [id]: { is_read: false, updated_at: T3 } });
    await ingestFeedArticles(FEED, [{
      guid: 'g2', title: 'title-g2', link: 'https://example.com/g2',
      publishedAt: '2026-11-30T00:00:00.000Z', summary: '', author: '',
    }], T3, null);
    const row = (await loadLocalArticles()).find((a) => a.id === id);
    expect(row.is_read).toBe(false);
    expect(row.state_at).toBe(T3);
    expect(await loadReadSyncPending()).toEqual({});
  });

  it('保留より新しい墓標があれば、取り込みでは墓標の既読で作られる', async () => {
    const FEED = { id: 'sync-feed', title: 'Sync' };
    const id = await articleId(FEED.id, 'g3');
    await putLocalTombstones([{ id, feed_id: FEED.id, read_at: T3, pruned_at: T3 }]);
    await saveReadSyncPending({ [id]: { is_read: true, updated_at: T1 } });
    await ingestFeedArticles(FEED, [{
      guid: 'g3', title: 'title-g3', link: 'https://example.com/g3',
      publishedAt: '2026-11-30T00:00:00.000Z', summary: '', author: '',
    }], T3, null);
    const row = (await loadLocalArticles()).find((a) => a.id === id);
    expect(row.is_read).toBe(true);
    expect(row.read_at).toBe(T3);
    expect(row.state_at).toBe(T3);
  });
});

describe('初回シード', () => {
  it('既読だけが read_at を updated_at として積まれ、2回目は積まれない', async () => {
    await putLocalArticles([
      rec('seed-1', { is_read: true, read_at: T1 }),
      rec('seed-2', { is_read: true, read_at: '', fetched_at: T2 }),
      rec('seed-3'),
    ]);
    expect(await seedReadSyncOutboxIfNeeded()).toBe(true);
    expect(await loadReadSyncOutbox()).toEqual([
      { article_id: 'seed-1', is_read: true, updated_at: T1 },
      { article_id: 'seed-2', is_read: true, updated_at: T2 },
    ]);
    expect(await getLocalMeta(READ_SYNC_SEEDED_KEY)).toBe(true);
    await saveReadSyncOutbox([]);
    expect(await seedReadSyncOutboxIfNeeded()).toBe(false);
    expect(await loadReadSyncOutbox()).toEqual([]);
  });
});

describe('createReadSync (同期の取りまとめ)', () => {
  beforeEach(async () => {
    // オーケストレーションの検証では種まきを切り離す。
    await setLocalMeta(READ_SYNC_SEEDED_KEY, true);
  });

  it('有効でなければ送信しない', async () => {
    const send = vi.fn(async () => ({ ok: true, states: [], watermark: 'w1' }));
    const sync = createReadSync({ send, enabled: () => false });
    expect(await sync.syncNow()).toEqual({ ok: false, skipped: true });
    expect(send).not.toHaveBeenCalled();
  });

  it('成功すると、送信分が outbox から落ち、状態が適用され、透かしが進む', async () => {
    await putLocalArticles([rec('cs-1')]);
    await enqueueReadSyncChanges([{ article_id: 'other-1', is_read: true, updated_at: T1 }]);
    await saveReadSyncWatermark('w0');
    const send = vi.fn(async () => ({
      ok: true,
      states: [{ article_id: 'cs-1', is_read: true, updated_at: T2 }],
      watermark: 'w1',
      full: false,
    }));
    const sync = createReadSync({ send, enabled: () => true });
    expect(await sync.syncNow()).toEqual({ ok: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toEqual({
      changes: [{ article_id: 'other-1', is_read: true, updated_at: T1 }],
      since: 'w0',
      // アプリ並び順の未送信分が無ければ null (相乗りなし)
      appSwitcherOrder: null,
    });
    expect(await loadReadSyncOutbox()).toEqual([]);
    const row = (await loadLocalArticles()).find((a) => a.id === 'cs-1');
    expect(row.is_read).toBe(true);
    expect(row.state_at).toBe(T2);
    expect(await loadReadSyncWatermark()).toBe('w1');
  });

  it('失敗すると outbox と透かしはそのまま残る', async () => {
    await enqueueReadSyncChanges([{ article_id: 'cs-2', is_read: true, updated_at: T1 }]);
    await saveReadSyncWatermark('w0');
    const send = vi.fn(async () => { throw new Error('network'); });
    const sync = createReadSync({ send, enabled: () => true });
    expect(await sync.syncNow()).toEqual({ ok: false });
    expect(await loadReadSyncOutbox()).toEqual([
      { article_id: 'cs-2', is_read: true, updated_at: T1 },
    ]);
    expect(await loadReadSyncWatermark()).toBe('w0');
  });

  it('送信は200件ずつ続けて送り、1回の同期で outbox を空にする', async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({
      article_id: `cs-many-${i}`, is_read: true, updated_at: T1,
    }));
    await saveReadSyncOutbox(many);
    const send = vi.fn(async () => ({ ok: true, states: [], watermark: 'w1' }));
    const sync = createReadSync({ send, enabled: () => true });
    expect(await sync.syncNow()).toEqual({ ok: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0].changes.length).toBe(200);
    expect(send.mock.calls[1][0].changes.length).toBe(50);
    expect(send.mock.calls[1][0].changes[0].article_id).toBe('cs-many-200');
    expect(await loadReadSyncOutbox()).toEqual([]);
  });

  it('pull が複数ページでも追いつくまで取り、full の保留は後続ページで消えない', async () => {
    await saveReadSyncPending({ 'old-pending': { is_read: true, updated_at: T1 } });
    expect(READ_SYNC_PULL_PAGE_SIZE).toBe(5000);
    const firstPage = Array.from({ length: 5000 }, (_, i) => ({
      article_id: `page1-${i}`, is_read: true, updated_at: T1,
    }));
    const responses = [
      { ok: true, states: firstPage, watermark: 'w1', full: true },
      {
        ok: true,
        states: [{ article_id: 'page2-0', is_read: true, updated_at: T2 }],
        watermark: 'w2',
        // サーバーが後続でも full を返した形でも、保留を作り直さない。
        full: true,
      },
    ];
    const send = vi.fn(async () => responses.shift());
    const sync = createReadSync({ send, enabled: () => true });
    expect(await sync.syncNow()).toEqual({ ok: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0].since).toBe('');
    expect(send.mock.calls[1][0].since).toBe('w1');
    const pending = await loadReadSyncPending();
    expect(pending['old-pending']).toBeUndefined();
    expect(Object.keys(pending)).toHaveLength(5001);
    expect(pending['page1-0']).toEqual({ is_read: true, updated_at: T1 });
    expect(pending['page2-0']).toEqual({ is_read: true, updated_at: T2 });
    expect(await loadReadSyncWatermark()).toBe('w2');
  });

  it('途中で失敗しても、済んだ push と pull の進捗は残る', async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({
      article_id: `cs-fail-${i}`, is_read: true, updated_at: T1,
    }));
    await saveReadSyncOutbox(many);
    let call = 0;
    const send = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return {
          ok: true,
          states: [{ article_id: 'pulled-1', is_read: true, updated_at: T2 }],
          watermark: 'w1',
          full: false,
        };
      }
      throw new Error('network');
    });
    const sync = createReadSync({ send, enabled: () => true });
    expect(await sync.syncNow()).toEqual({ ok: false });
    const left = await loadReadSyncOutbox();
    expect(left).toHaveLength(50);
    expect(left[0].article_id).toBe('cs-fail-200');
    expect(await loadReadSyncWatermark()).toBe('w1');
    expect(await loadReadSyncPending()).toEqual({
      'pulled-1': { is_read: true, updated_at: T2 },
    });
  });

  it('透かしが進まないのに続きがある応答では、同じページを繰り返さない', async () => {
    await saveReadSyncWatermark('w0');
    const page = Array.from({ length: 5000 }, (_, i) => ({
      article_id: `stuck-${i}`, is_read: true, updated_at: T1,
    }));
    const send = vi.fn(async () => ({ ok: true, states: page, watermark: 'w0', full: false }));
    const sync = createReadSync({ send, enabled: () => true });
    expect(await sync.syncNow()).toEqual({ ok: false });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await loadReadSyncWatermark()).toBe('w0');
  });

  it('透かしは V2 キーで、V1 の値は使わず full pull から始める', async () => {
    expect(READ_SYNC_WATERMARK_KEY).toBe('readSyncWatermarkV2');
    await setLocalMeta('readSyncWatermarkV1', 'old-watermark');
    await enqueueReadSyncChanges([{ article_id: 'cs-v2', is_read: true, updated_at: T1 }]);
    const send = vi.fn(async () => ({ ok: true, states: [], watermark: 'w-new', full: true }));
    const sync = createReadSync({ send, enabled: () => true });
    expect(await sync.syncNow()).toEqual({ ok: true });
    expect(send.mock.calls[0][0].since).toBe('');
    expect(send.mock.calls[0][0].changes).toEqual([
      { article_id: 'cs-v2', is_read: true, updated_at: T1 },
    ]);
    expect(await loadReadSyncWatermark()).toBe('w-new');
    expect(await getLocalMeta('readSyncWatermarkV1')).toBe('old-watermark');
  });

  it('送信中に積まれた新しい変更は、送信済みの除去で消えず次ラウンドで送られる', async () => {
    await saveReadSyncOutbox([{ article_id: 'cs-3', is_read: true, updated_at: T1 }]);
    let call = 0;
    const send = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        await enqueueReadSyncChanges([{ article_id: 'cs-3', is_read: false, updated_at: T2 }]);
      }
      return { ok: true, states: [], watermark: 'w1' };
    });
    const sync = createReadSync({ send, enabled: () => true });
    expect(await sync.syncNow()).toEqual({ ok: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].changes).toEqual([
      { article_id: 'cs-3', is_read: false, updated_at: T2 },
    ]);
    expect(await loadReadSyncOutbox()).toEqual([]);
  });

  it('初回は種まきした既読が送信される', async () => {
    await setLocalMeta(READ_SYNC_SEEDED_KEY, false);
    await putLocalArticles([rec('cs-4', { is_read: true, read_at: T1 })]);
    const send = vi.fn(async () => ({ ok: true, states: [], watermark: 'w1' }));
    const sync = createReadSync({ send, enabled: () => true });
    expect(await sync.syncNow()).toEqual({ ok: true });
    expect(send.mock.calls[0][0].changes).toEqual([
      { article_id: 'cs-4', is_read: true, updated_at: T1 },
    ]);
    expect(await loadReadSyncOutbox()).toEqual([]);
  });

  it('schedule は連続呼び出しを1回の同期にまとめる', async () => {
    const timers = new Map();
    let seq = 0;
    const send = vi.fn(async () => ({ ok: true, states: [], watermark: 'w1' }));
    const sync = createReadSync({
      send,
      enabled: () => true,
      scheduleDelayMs: 5000,
      setTimeoutFn: (fn, ms) => { const id = ++seq; timers.set(id, { fn, ms }); return id; },
      clearTimeoutFn: (id) => { timers.delete(id); },
    });
    sync.schedule();
    sync.schedule();
    sync.schedule();
    expect(timers.size).toBe(1);
    const [{ fn, ms }] = [...timers.values()];
    expect(ms).toBe(5000);
    fn();
    // 同期の非同期処理 (DB 読み書き) が済むまで待つ。
    for (let i = 0; i < 20 && send.mock.calls.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(send).toHaveBeenCalledTimes(1);
  });
});
