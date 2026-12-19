import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import {
  localDbName,
  openLocalDb,
  closeLocalDb,
  saveLocalFeeds,
  loadLocalFeeds,
  putLocalArticles,
  loadLocalArticles,
  deleteLocalArticles,
  setLocalArticleRead,
  setLocalArticleStar,
  syncLocalArticleStars,
  setLocalArticlePlayPos,
  clearLocalArticlePlayPos,
  stampLegacyLocalArticlePlayPos,
  effectivePlayPos,
  needsLegacyPlayPosStamp,
  PLAY_POS_KEEP_MS,
  clearLocalArticleAudio,
  refreshLocalAudioTimestamps,
  articleRecordToView,
  markLocalArticlesRead,
  ingestFeedArticles,
  planTombstones,
  putLocalTombstones,
  loadLocalTombstones,
  deleteLocalTombstones,
  getLocalMeta,
  setLocalMeta,
  planUpserts,
  applyTransferredState,
  migrateFeedHashIds,
  migrateYouTubeChannelUrlIds,
  transferKey,
  FEED_HASH_MIGRATED_KEY,
  FEED_HASH_TRANSFER_KEY,
  YT_CHANNEL_URL_MIGRATED_KEY,
} from '../src/lib/localDb.js';
import { articleId } from '../src/lib/articleId.js';
import { feedIdFromUrl } from '../src/lib/feedHash.js';

// IndexedDB ラッパー層の検証 (計画関数は localPlan.test.js 側)。
// jsdom には IndexedDB が無いため fake-indexeddb で代替する。

const rec = (id, extra = {}) => ({
  id, feed_id: 'nhk', title: id, link: `https://example.com/${id}`,
  published_at: '2026-11-13T00:00:00.000Z', fetched_at: '2026-11-14T00:00:00.000Z',
  summary: '', author: '', is_read: false, read_at: '',
  ...extra,
});

describe('localDbName', () => {
  it('本番とステージングで DB 名が分かれる', () => {
    expect(localDbName({})).toBe('reader:db:v1');
    expect(localDbName({ VITE_STAGING: '1' })).toBe('reader:db:v1:staging');
    expect(localDbName({})).not.toBe(localDbName({ VITE_STAGING: '1' }));
  });
});

describe('フィードの保存と読み戻し', () => {
  it('保存した順序のまま読み戻し、sortOrder は表に出ない', async () => {
    const feeds = [
      { id: 'zenn', title: 'Zenn', url: 'https://example.com/zenn' },
      { id: 'asahi', title: '朝日', url: 'https://example.com/asahi' },
      { id: 'nhk', title: 'NHK', url: 'https://example.com/nhk' },
    ];
    await saveLocalFeeds(feeds);
    const loaded = await loadLocalFeeds();
    // keyPath の辞書順 (asahi, nhk, zenn) ではなく保存順で返る。
    expect(loaded.map((f) => f.id)).toEqual(['zenn', 'asahi', 'nhk']);
    expect(loaded[0]).toEqual(feeds[0]);
    expect(loaded.every((f) => !('sortOrder' in f))).toBe(true);
  });
});

describe('既読の書き換え', () => {
  it('markLocalArticlesRead は未読だけを既読化し、既読の read_at は保つ', async () => {
    await putLocalArticles([
      rec('mark-unread'),
      rec('mark-read', { is_read: true, read_at: '2026-11-01T00:00:00.000Z' }),
    ]);
    await markLocalArticlesRead(['mark-unread', 'mark-read'], '2026-11-14T03:00:00.000Z');
    const all = await loadLocalArticles();
    const newly = all.find((a) => a.id === 'mark-unread');
    const already = all.find((a) => a.id === 'mark-read');
    expect(newly.is_read).toBe(true);
    expect(newly.read_at).toBe('2026-11-14T03:00:00.000Z');
    expect(already.read_at).toBe('2026-11-01T00:00:00.000Z');
    await deleteLocalArticles(['mark-unread', 'mark-read']);
  });
  it('setLocalArticleRead は対象が無ければ何もしない', async () => {
    await setLocalArticleRead('no-such-article', true, '2026-11-14T03:00:00.000Z');
    const all = await loadLocalArticles();
    expect(all.some((a) => a.id === 'no-such-article')).toBe(false);
  });
  it('setLocalArticleRead は既存記事の状態を切り替える', async () => {
    await putLocalArticles([rec('toggle-1')]);
    await setLocalArticleRead('toggle-1', true, '2026-11-14T04:00:00.000Z');
    let row = (await loadLocalArticles()).find((a) => a.id === 'toggle-1');
    expect(row.is_read).toBe(true);
    expect(row.read_at).toBe('2026-11-14T04:00:00.000Z');
    await setLocalArticleRead('toggle-1', false, '');
    row = (await loadLocalArticles()).find((a) => a.id === 'toggle-1');
    expect(row.is_read).toBe(false);
    expect(row.read_at).toBe('');
    await deleteLocalArticles(['toggle-1']);
  });
});

describe('再生位置の保存', () => {
  it('setLocalArticlePlayPos は秒を切り捨てて保存時刻と一緒に保存し、clear で両方 0 に戻る', async () => {
    const savedAt = Date.parse('2026-12-07T00:00:00.000Z');
    await putLocalArticles([rec('pos-1')]);
    await setLocalArticlePlayPos('pos-1', 123.9, savedAt);
    let row = (await loadLocalArticles()).find((a) => a.id === 'pos-1');
    expect(row.play_pos).toBe(123);
    expect(row.play_pos_at).toBe(savedAt);
    await clearLocalArticlePlayPos('pos-1');
    row = (await loadLocalArticles()).find((a) => a.id === 'pos-1');
    expect(row.play_pos).toBe(0);
    expect(row.play_pos_at).toBe(0);
    await deleteLocalArticles(['pos-1']);
  });
  it('対象が無ければ何もしない', async () => {
    await setLocalArticlePlayPos('no-such-episode', 60);
    const all = await loadLocalArticles();
    expect(all.some((a) => a.id === 'no-such-episode')).toBe(false);
  });
  it('保存から24時間未満は保持し、24時間ちょうどで忘れる', () => {
    const savedAt = Date.parse('2026-12-07T00:00:00.000Z');
    const record = { play_pos: 321, play_pos_at: savedAt, duration_sec: 3600 };
    expect(effectivePlayPos(record, savedAt + PLAY_POS_KEEP_MS - 1)).toBe(321);
    expect(effectivePlayPos(record, savedAt + PLAY_POS_KEEP_MS)).toBe(0);
    expect(articleRecordToView(record, 'Pod', savedAt + PLAY_POS_KEEP_MS).playPos).toBe(0);
  });
  it('保存時刻が無い旧レコードは刻印までの猶予として位置を保持する', () => {
    const now = Date.parse('2026-12-07T00:00:00.000Z');
    const record = { play_pos: 321, duration_sec: 3600 };
    expect(needsLegacyPlayPosStamp(record)).toBe(true);
    expect(effectivePlayPos(record, now)).toBe(321);
    expect(needsLegacyPlayPosStamp({ ...record, play_pos_at: now })).toBe(false);
    expect(needsLegacyPlayPosStamp({ play_pos: 0 })).toBe(false);
  });
  it('長さが判明していて10分未満なら覚えず、ちょうど600秒と長さ不明は保持する', () => {
    const savedAt = Date.parse('2026-12-07T00:00:00.000Z');
    const base = { play_pos: 321, play_pos_at: savedAt };
    expect(effectivePlayPos({ ...base, duration_sec: 599 }, savedAt)).toBe(0);
    expect(articleRecordToView({ ...base, duration_sec: 599 }, 'Pod', savedAt).playPos).toBe(0);
    expect(effectivePlayPos({ ...base, duration_sec: 600 }, savedAt)).toBe(321);
    expect(articleRecordToView({ ...base, duration_sec: 600 }, 'Pod', savedAt).playPos).toBe(321);
    expect(effectivePlayPos({ ...base, duration_sec: null }, savedAt)).toBe(321);
    expect(articleRecordToView({ ...base, duration_sec: null }, 'Pod', savedAt).playPos).toBe(321);
  });
  it('旧レコードへ現在時刻を一度だけ刻印し、刻印済みと位置なしには触らない', async () => {
    const stampedAt = Date.parse('2026-12-07T00:00:00.000Z');
    const alreadyAt = stampedAt - 60_000;
    await putLocalArticles([
      rec('pos-legacy', { play_pos: 111 }),
      rec('pos-stamped', { play_pos: 222, play_pos_at: alreadyAt }),
      rec('pos-none', { play_pos: 0 }),
    ]);
    await expect(stampLegacyLocalArticlePlayPos(stampedAt)).resolves.toBe(1);
    let rows = await loadLocalArticles();
    const byId = (id) => rows.find((a) => a.id === id);
    expect(byId('pos-legacy').play_pos_at).toBe(stampedAt);
    expect(byId('pos-stamped').play_pos_at).toBe(alreadyAt);
    expect(byId('pos-none').play_pos_at).toBeUndefined();
    await expect(stampLegacyLocalArticlePlayPos(stampedAt + 60_000)).resolves.toBe(0);
    rows = await loadLocalArticles();
    expect(rows.find((a) => a.id === 'pos-legacy').play_pos_at).toBe(stampedAt);
    await deleteLocalArticles(['pos-legacy', 'pos-stamped', 'pos-none']);
  });
});

describe('音声URLの取り消し', () => {
  it('clearLocalArticleAudio は URL・受け取り時刻・印だけを消し、他の状態は保つ', async () => {
    await putLocalArticles([rec('aud-1', {
      audio_url: 'https://example.com/aud-1.mp3',
      audio_url_at: '2026-11-14T00:00:00.000Z',
      audio_stale: true,
      duration_sec: 600,
      play_pos: 30,
      is_read: true,
      read_at: '2026-11-14T01:00:00.000Z',
    })]);
    await clearLocalArticleAudio('aud-1');
    const row = (await loadLocalArticles()).find((a) => a.id === 'aud-1');
    expect(row.audio_url).toBe('');
    expect(row.audio_url_at).toBe('');
    expect(row.audio_stale).toBe(false);
    expect(row.duration_sec).toBe(600);
    expect(row.play_pos).toBe(30);
    expect(row.is_read).toBe(true);
    await deleteLocalArticles(['aud-1']);
  });
  it('対象が無ければ何もしない', async () => {
    await clearLocalArticleAudio('no-such-episode');
    const all = await loadLocalArticles();
    expect(all.some((a) => a.id === 'no-such-episode')).toBe(false);
  });
});

describe('未変更フィードの音声URL時刻の更新 (refreshLocalAudioTimestamps)', () => {
  it('新鮮なURLを持つ記事だけ受け取り時刻が進み、表示側で stale でなくなる', async () => {
    const OLD_AT = '2026-11-14T00:00:00.000Z';
    const NOW = '2026-11-14T12:00:00.000Z';
    await putLocalArticles([
      rec('touch-1', { audio_url: 'https://example.com/touch-1.mp3', audio_url_at: OLD_AT, audio_stale: false }),
      rec('touch-2', { audio_url: 'https://example.com/touch-2.mp3', audio_url_at: OLD_AT, audio_stale: true }),
      rec('touch-3', {}),
      rec('touch-4', { feed_id: 'other', audio_url: 'https://example.com/touch-4.mp3', audio_url_at: OLD_AT, audio_stale: false }),
    ]);
    // 更新前は、touch-1 は受け取りから12時間経っており、表示側では
    // URL は残るが stale 扱いになる。
    let rows = await loadLocalArticles();
    const beforeView = articleRecordToView(rows.find((a) => a.id === 'touch-1'), 'NHK', Date.parse(NOW));
    expect(beforeView.audioUrl).toBe('https://example.com/touch-1.mp3');
    expect(beforeView.audioStale).toBe(true);
    await refreshLocalAudioTimestamps('nhk', NOW);
    rows = await loadLocalArticles();
    const byId = (id) => rows.find((a) => a.id === id);
    expect(byId('touch-1').audio_url_at).toBe(NOW);
    expect(byId('touch-2').audio_url_at).toBe(OLD_AT); // 印つきは保持判定の起点を保つ
    expect(byId('touch-3').audio_url_at).toBeUndefined(); // URLが無い記事は触らない
    expect(byId('touch-4').audio_url_at).toBe(OLD_AT); // 他フィードは触らない
    // 表示側でも stale が解ける (受け取り時刻が進んだため)。
    const afterView = articleRecordToView(byId('touch-1'), 'NHK', Date.parse(NOW));
    expect(afterView.audioUrl).toBe('https://example.com/touch-1.mp3');
    expect(afterView.audioStale).toBe(false);
    await deleteLocalArticles(['touch-1', 'touch-2', 'touch-3', 'touch-4']);
  });
});

describe('スターの書き換えと同期', () => {
  it('setLocalArticleStar はスター項目だけを切り替える', async () => {
    await putLocalArticles([rec('star-1', { is_read: true, play_pos: 12 })]);
    await setLocalArticleStar('star-1', true, 'on');
    let row = (await loadLocalArticles()).find((a) => a.id === 'star-1');
    expect(row.starred).toBe(true);
    expect(row.star_state).toBe('on');
    expect(row.is_read).toBe(true);
    expect(row.play_pos).toBe(12);
    await setLocalArticleStar('star-1', false, 'off');
    row = (await loadLocalArticles()).find((a) => a.id === 'star-1');
    expect(row.starred).toBe(false);
    expect(row.star_state).toBe('off');
    await deleteLocalArticles(['star-1']);
  });
  it('setLocalArticleStar は対象が無ければ何もしない', async () => {
    await setLocalArticleStar('no-such-article', true, 'on');
    const all = await loadLocalArticles();
    expect(all.some((a) => a.id === 'no-such-article')).toBe(false);
  });
  it('syncLocalArticleStars はサーバー値で上書きし、ローカルに無い記事は作らない', async () => {
    await putLocalArticles([
      rec('star-2', { starred: false, star_state: '' }),
      rec('star-3', { starred: true, star_state: 'on' }),
    ]);
    await syncLocalArticleStars([
      { id: 'star-2', starred: true, star_state: '' },
      { id: 'star-3', starred: false, star_state: 'off' },
      { id: 'star-absent', starred: true, star_state: 'on' },
    ]);
    const rows = await loadLocalArticles();
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId['star-2'].starred).toBe(true);
    expect(byId['star-2'].star_state).toBe('');
    expect(byId['star-3'].starred).toBe(false);
    expect(byId['star-3'].star_state).toBe('off');
    expect(byId['star-absent']).toBeUndefined();
    await deleteLocalArticles(['star-2', 'star-3']);
  });
});

describe('ingestFeedArticles (取り込みは書き込み時点で最新状態とマージする)', () => {
  const FEED = { id: 'ingest-feed', title: 'Ingest' };
  const FETCHED1 = '2026-11-14T01:00:00.000Z';
  const FETCHED2 = '2026-11-14T06:00:00.000Z';
  const READ_AT = '2026-11-14T02:00:00.000Z';
  const makeEntries = (titlePrefix = 'title') => ['a1', 'a2', 'a3'].map((g) => ({
    guid: g,
    title: `${titlePrefix}-${g}`,
    link: `https://example.com/${g}`,
    publishedAt: '2026-11-13T00:00:00.000Z',
    summary: '',
    author: '',
    audioUrl: `https://example.com/${g}.mp3`,
    durationSec: 600,
  }));
  const idOf = (g) => articleId(FEED.id, g);
  const rowsOfFeed = async () =>
    (await loadLocalArticles()).filter((a) => a.feed_id === FEED.id);
  const cleanup = async () => {
    const rows = await rowsOfFeed();
    await deleteLocalArticles(rows.map((a) => a.id));
  };

  it('取り込み後に付けた既読は、次の取り込みで巻き戻らない', async () => {
    await cleanup();
    await ingestFeedArticles(FEED, makeEntries(), FETCHED1, null);
    let rows = await rowsOfFeed();
    expect(rows.length).toBe(3);
    expect(rows.every((a) => !a.is_read)).toBe(true);

    // 取得の合間に「すべて既読」が走った状況を再現する。
    await markLocalArticlesRead(rows.map((a) => a.id), READ_AT);

    await ingestFeedArticles(FEED, makeEntries(), FETCHED2, null);
    rows = await rowsOfFeed();
    expect(rows.length).toBe(3);
    expect(rows.every((a) => a.is_read)).toBe(true);
    expect(rows.every((a) => a.read_at === READ_AT)).toBe(true);
    await cleanup();
  });

  it('取り込み後に付けたスターは、次の取り込みで巻き戻らない', async () => {
    await cleanup();
    await ingestFeedArticles(FEED, makeEntries(), FETCHED1, null);
    const target = await idOf('a1');
    await setLocalArticleStar(target, true, 'on');

    await ingestFeedArticles(FEED, makeEntries('renamed'), FETCHED2, null);
    const rows = await rowsOfFeed();
    const row = rows.find((a) => a.id === target);
    expect(row.starred).toBe(true);
    expect(row.star_state).toBe('on');
    expect(rows.filter((a) => a.id !== target).every((a) => !a.starred && (a.star_state || '') === '')).toBe(true);
    await cleanup();
  });

  it('取り込み後に保存した再生位置は、次の取り込みで巻き戻らない', async () => {
    await cleanup();
    await ingestFeedArticles(FEED, makeEntries(), FETCHED1, null);
    const target = await idOf('a1');
    await setLocalArticlePlayPos(target, 321);

    // メタデータが変わったエントリで取り込み直しても、状態は保たれる。
    await ingestFeedArticles(FEED, makeEntries('renamed'), FETCHED2, null);
    const rows = await rowsOfFeed();
    const row = rows.find((a) => a.id === target);
    expect(row.play_pos).toBe(321);
    expect(row.title).toBe('renamed-a1');
    expect(rows.filter((a) => a.id !== target).every((a) => a.play_pos === 0)).toBe(true);
    await cleanup();
  });

  it('既読化→取り込み→既読化の順でも、既読は既読のまま保たれる', async () => {
    await cleanup();
    await ingestFeedArticles(FEED, makeEntries(), FETCHED1, null);
    const first = await idOf('a1');
    const second = await idOf('a2');
    await markLocalArticlesRead([first], READ_AT);
    await ingestFeedArticles(FEED, makeEntries(), FETCHED2, null);
    await markLocalArticlesRead([second], READ_AT);
    await ingestFeedArticles(FEED, makeEntries(), FETCHED2, null);
    const rows = await rowsOfFeed();
    expect(rows.find((a) => a.id === first).is_read).toBe(true);
    expect(rows.find((a) => a.id === second).is_read).toBe(true);
    expect(rows.find((a) => a.id !== first && a.id !== second).is_read).toBe(false);
    await cleanup();
  });

  it('付け替え状態は新規レコードへだけ戻り、既存レコードは上書きしない', async () => {
    await cleanup();
    const transfer = {
      [transferKey(FEED.id, 'https://example.com/a1')]: {
        is_read: true, read_at: '2026-11-12T00:00:00.000Z',
        play_pos: 77, fetched_at: '2026-11-10T00:00:00.000Z',
      },
    };
    const { consumedKeys } = await ingestFeedArticles(FEED, makeEntries(), FETCHED1, transfer);
    expect(consumedKeys).toEqual([transferKey(FEED.id, 'https://example.com/a1')]);
    let rows = await rowsOfFeed();
    const restored = rows.find((a) => a.link === 'https://example.com/a1');
    expect(restored.is_read).toBe(true);
    expect(restored.play_pos).toBe(77);
    expect(restored.fetched_at).toBe('2026-11-10T00:00:00.000Z');

    // 同じマップが残っていても、既存レコードの新しい状態は守られる。
    await setLocalArticleRead(restored.id, false, '');
    const again = await ingestFeedArticles(FEED, makeEntries(), FETCHED2, transfer);
    expect(again.consumedKeys).toEqual([]);
    rows = await rowsOfFeed();
    expect(rows.find((a) => a.id === restored.id).is_read).toBe(false);
    await cleanup();
  });
});

describe('メタ情報', () => {
  it('setLocalMeta / getLocalMeta の往復', async () => {
    await setLocalMeta('statesImportedV2', true);
    await expect(getLocalMeta('statesImportedV2')).resolves.toBe(true);
    await setLocalMeta('someCount', 42);
    await expect(getLocalMeta('someCount')).resolves.toBe(42);
    await expect(getLocalMeta('never-set')).resolves.toBeUndefined();
  });
});

describe('フィードIDのハッシュ化の移行 (migrateFeedHashIds)', () => {
  const NHK_URL = 'https://www3.nhk.or.jp/rss/news/cat0.xml';
  const YT_URL = 'https://www.youtube.com/feeds/videos.xml?channel_id=UCx';
  const LINK = 'https://example.com/a/1';
  const WATCH = 'https://www.youtube.com/watch?v=vid1';

  it('旧IDの記事を付け替え、既読と再生位置を引き継ぎ、二度目は走らない', async () => {
    const newNhk = await feedIdFromUrl(NHK_URL);
    const newYt = await feedIdFromUrl(YT_URL);
    const directId = await articleId('nhk', LINK);
    const stagedId = await articleId('yt-x', 'vid1');
    await saveLocalFeeds([
      { id: 'nhk', title: 'NHK', url: NHK_URL },
      { id: 'yt-x', title: 'YT', url: YT_URL },
    ]);
    await putLocalArticles([
      rec(directId, {
        feed_id: 'nhk', link: LINK, is_read: true,
        read_at: '2026-11-14T01:00:00.000Z', play_pos: 33,
      }),
      rec(stagedId, {
        feed_id: 'yt-x', link: WATCH, is_read: true,
        read_at: '2026-11-12T00:00:00.000Z', play_pos: 77,
        fetched_at: '2026-11-10T00:00:00.000Z',
      }),
    ]);

    const result = await migrateFeedHashIds();
    expect(result).toEqual({ migrated: true, rekeyed: 1, staged: 1 });
    await expect(getLocalMeta(FEED_HASH_MIGRATED_KEY)).resolves.toBe(true);

    // guid がリンクと同じ記事は、その場で新しい ID へ付け替わる。
    let all = await loadLocalArticles();
    const moved = all.find((a) => a.feed_id === newNhk);
    expect(moved).toBeTruthy();
    expect(moved.id).toBe(await articleId(newNhk, LINK));
    expect(moved.is_read).toBe(true);
    expect(moved.read_at).toBe('2026-11-14T01:00:00.000Z');
    expect(moved.play_pos).toBe(33);
    expect(all.some((a) => a.id === directId)).toBe(false);

    // YouTube の記事は旧レコードが消え、状態が付け替えマップへ退避する。
    expect(all.some((a) => a.id === stagedId)).toBe(false);
    const transfer = await getLocalMeta(FEED_HASH_TRANSFER_KEY);
    expect(transfer).toEqual({
      [transferKey(newYt, WATCH)]: {
        is_read: true, read_at: '2026-11-12T00:00:00.000Z',
        play_pos: 77, play_pos_at: 0, fetched_at: '2026-11-10T00:00:00.000Z',
      },
    });

    // 再取得の取り込みで、退避した状態が新しい記事へ戻る (重複は出ない)。
    const byId = {};
    all.forEach((r) => { byId[r.id] = r; });
    const entries = [{
      guid: 'vid1', title: 'v', link: WATCH,
      publishedAt: '2026-11-13T00:00:00.000Z', summary: '', author: '',
      audioUrl: '', durationSec: null,
    }];
    const planned = await planUpserts(byId, entries, { id: newYt }, '2026-11-14T05:00:00.000Z');
    const applied = applyTransferredState(planned, transfer, newYt, byId);
    expect(applied.consumedKeys).toEqual([transferKey(newYt, WATCH)]);
    await putLocalArticles(applied.records);
    all = await loadLocalArticles();
    const restored = all.filter((a) => a.feed_id === newYt);
    expect(restored.length).toBe(1);
    expect(restored[0].is_read).toBe(true);
    expect(restored[0].play_pos).toBe(77);
    expect(restored[0].fetched_at).toBe('2026-11-10T00:00:00.000Z');

    // フラグがあるので二度目は走らず、付け替えも繰り返さない。
    await expect(migrateFeedHashIds()).resolves.toEqual({ migrated: false });
    all = await loadLocalArticles();
    expect(all.filter((a) => a.feed_id === newNhk).length).toBe(1);
    expect(all.filter((a) => a.feed_id === newYt).length).toBe(1);

    // 後片付け (このファイルの他テストへ影響を残さない)。
    await deleteLocalArticles(all.map((a) => a.id));
    await saveLocalFeeds([]);
    await setLocalMeta(FEED_HASH_MIGRATED_KEY, undefined);
    await setLocalMeta(FEED_HASH_TRANSFER_KEY, undefined);
  });
});

describe('YouTube URL 形式変更の移行 (migrateYouTubeChannelUrlIds)', () => {
  const UC = 'UCxNfaRC6MbAnwSR1Dqqv69A';
  const LEGACY_URL = `https://www.youtube.com/feeds/videos.xml?channel_id=${UC}`;
  const CHANNEL_URL = `https://www.youtube.com/channel/${UC}`;
  const NHK_URL = 'https://www3.nhk.or.jp/rss/news/cat0.xml';
  const WATCH = 'https://www.youtube.com/watch?v=vid1';
  const WEIRD = 'https://example.com/not-a-video';

  it('サーバーが新形式を返してから付け替え、完了後は二度走らない', async () => {
    const oldId = await feedIdFromUrl(LEGACY_URL);
    const newId = await feedIdFromUrl(CHANNEL_URL);
    const nhkId = await feedIdFromUrl(NHK_URL);
    const videoArticleId = await articleId(oldId, 'vid1');
    const weirdArticleId = await articleId(oldId, 'mystery');
    const nhkArticleId = await articleId(nhkId, 'n1');
    await saveLocalFeeds([
      { id: oldId, title: 'YT', url: LEGACY_URL },
      { id: nhkId, title: 'NHK', url: NHK_URL },
    ]);
    await putLocalArticles([
      rec(videoArticleId, {
        feed_id: oldId, link: WATCH, is_read: true,
        read_at: '2026-11-12T00:00:00.000Z', play_pos: 77,
        audio_url: 'https://example.com/vid1.mp3', duration_sec: 321,
        fetched_at: '2026-11-10T00:00:00.000Z',
      }),
      rec(weirdArticleId, {
        feed_id: oldId, link: WEIRD, is_read: true,
        read_at: '2026-11-12T00:00:00.000Z', play_pos: 5,
        fetched_at: '2026-11-10T00:00:00.000Z',
      }),
      rec(nhkArticleId, { feed_id: nhkId, link: 'https://example.com/n1' }),
    ]);
    const nhkFeed = { id: nhkId, title: 'NHK', url: NHK_URL };

    // サーバー側がまだ旧形式の間は、付け替えもフラグも起きない。
    const before = await migrateYouTubeChannelUrlIds([
      { id: oldId, title: 'YT', url: LEGACY_URL }, nhkFeed,
    ]);
    expect(before.complete).toBe(false);
    await expect(getLocalMeta(YT_CHANNEL_URL_MIGRATED_KEY)).resolves.toBeUndefined();
    let all = await loadLocalArticles();
    expect(all.some((a) => a.id === videoArticleId)).toBe(true);

    // サーバーが新形式を返し始めたら付け替える。
    const result = await migrateYouTubeChannelUrlIds([
      { id: newId, title: 'YT', url: CHANNEL_URL }, nhkFeed,
    ]);
    expect(result).toEqual({ migrated: true, complete: true, rekeyed: 1, staged: 1 });
    await expect(getLocalMeta(YT_CHANNEL_URL_MIGRATED_KEY)).resolves.toBe(true);

    all = await loadLocalArticles();
    // 動画 ID が取れる記事は、その場で新しい ID へ。状態と音声情報も保つ。
    const moved = all.find((a) => a.feed_id === newId);
    expect(moved).toBeTruthy();
    expect(moved.id).toBe(await articleId(newId, 'vid1'));
    expect(moved.is_read).toBe(true);
    expect(moved.read_at).toBe('2026-11-12T00:00:00.000Z');
    expect(moved.play_pos).toBe(77);
    expect(moved.audio_url).toBe('https://example.com/vid1.mp3');
    expect(moved.duration_sec).toBe(321);
    expect(all.some((a) => a.id === videoArticleId)).toBe(false);
    // 動画 ID が取れない記事は旧レコードが消え、状態が付け替えマップへ。
    expect(all.some((a) => a.id === weirdArticleId)).toBe(false);
    const transfer = await getLocalMeta(FEED_HASH_TRANSFER_KEY);
    expect(transfer).toEqual({
      [transferKey(newId, WEIRD)]: {
        is_read: true, read_at: '2026-11-12T00:00:00.000Z',
        play_pos: 5, play_pos_at: 0, fetched_at: '2026-11-10T00:00:00.000Z',
      },
    });
    // YouTube 以外のフィードの記事には触らない。
    expect(all.some((a) => a.id === nhkArticleId && a.feed_id === nhkId)).toBe(true);

    // フラグがあるので二度目は走らない。
    await expect(migrateYouTubeChannelUrlIds([
      { id: newId, title: 'YT', url: CHANNEL_URL }, nhkFeed,
    ])).resolves.toEqual({ migrated: false });

    // 後片付け (このファイルの他テストへ影響を残さない)。
    await deleteLocalArticles((await loadLocalArticles()).map((a) => a.id));
    await saveLocalFeeds([]);
    await setLocalMeta(YT_CHANNEL_URL_MIGRATED_KEY, undefined);
    await setLocalMeta(FEED_HASH_TRANSFER_KEY, undefined);
  });

  it('旧形式のフィードが無ければ何もせず完了する', async () => {
    await saveLocalFeeds([{ id: 'nhk', title: 'NHK', url: NHK_URL }]);
    const result = await migrateYouTubeChannelUrlIds([{ id: 'nhk', title: 'NHK', url: NHK_URL }]);
    expect(result).toEqual({ migrated: true, complete: true, rekeyed: 0, staged: 0 });
    await expect(getLocalMeta(YT_CHANNEL_URL_MIGRATED_KEY)).resolves.toBe(true);
    await saveLocalFeeds([]);
    await setLocalMeta(YT_CHANNEL_URL_MIGRATED_KEY, undefined);
  });
});

describe('DB 接続のクローズ (closeLocalDb)', () => {
  it('閉じた後は開き直して、保存済みの内容を読み戻せる', async () => {
    await saveLocalFeeds([
      { id: 'zenn', title: 'Zenn', url: 'https://example.com/zenn' },
    ]);
    closeLocalDb();
    const loaded = await loadLocalFeeds();
    expect(loaded.map((f) => f.id)).toEqual(['zenn']);
  });

  it('開いていない状態で閉じてもエラーにならない', () => {
    closeLocalDb();
    expect(() => closeLocalDb()).not.toThrow();
  });

  it('開くのに失敗した試行はキャッシュに残らず、次回開き直せる', async () => {
    await saveLocalFeeds([
      { id: 'zenn', title: 'Zenn', url: 'https://example.com/zenn' },
    ]);
    closeLocalDb();
    const realOpen = indexedDB.open.bind(indexedDB);
    let calls = 0;
    const spy = vi.spyOn(indexedDB, 'open').mockImplementation((...args) => {
      calls += 1;
      if (calls > 1) return realOpen(...args);
      const req = {};
      queueMicrotask(() => req.onerror && req.onerror());
      return req;
    });
    try {
      await expect(openLocalDb()).rejects.toThrow('indexeddb_open_failed');
      const loaded = await loadLocalFeeds();
      expect(loaded.map((f) => f.id)).toEqual(['zenn']);
      expect(calls).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('blocked で失敗した試行もキャッシュに残らず、次回開き直せる', async () => {
    closeLocalDb();
    const realOpen = indexedDB.open.bind(indexedDB);
    let calls = 0;
    const spy = vi.spyOn(indexedDB, 'open').mockImplementation((...args) => {
      calls += 1;
      if (calls > 1) return realOpen(...args);
      const req = {};
      queueMicrotask(() => req.onblocked && req.onblocked());
      return req;
    });
    try {
      await expect(openLocalDb()).rejects.toThrow('indexeddb_blocked');
      await expect(loadLocalFeeds()).resolves.toEqual([
        expect.objectContaining({ id: 'zenn' }),
      ]);
      expect(calls).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('ingestFeedArticles の削除同期 (syncDeletes)', () => {
  const FEED = { id: 'sync-feed', title: 'Sync', url: 'https://example.com/sync.xml', syncDeletes: true };
  const FETCHED1 = '2026-11-14T01:00:00.000Z';
  const FETCHED2 = '2026-11-15T01:00:00.000Z';
  const entry = (g) => ({
    guid: g,
    title: `t-${g}`,
    link: `https://example.com/${g}`,
    publishedAt: '2026-11-13T00:00:00.000Z',
    summary: '',
    author: '',
    audioUrl: '',
    durationSec: null,
  });
  const rowsOfFeed = async (feedId) =>
    (await loadLocalArticles()).filter((a) => a.feed_id === feedId);
  const cleanupFeed = async (feedId) => {
    const rows = await rowsOfFeed(feedId);
    await deleteLocalArticles(rows.map((a) => a.id));
  };

  it('完全な取得では、フィードから消えた記事が端末からも消える', async () => {
    await cleanupFeed(FEED.id);
    await ingestFeedArticles(FEED, [entry('a1'), entry('a2'), entry('a3')], FETCHED1, null, { feedComplete: true });
    expect((await rowsOfFeed(FEED.id)).length).toBe(3);
    const { syncDeletedIds } = await ingestFeedArticles(FEED, [entry('a1'), entry('a3')], FETCHED2, null, { feedComplete: true });
    const rows = await rowsOfFeed(FEED.id);
    expect(rows.map((a) => a.title).sort()).toEqual(['t-a1', 't-a3']);
    expect(syncDeletedIds.length).toBe(1);
  });

  it('文書が不完全 (feedComplete でない) なら消さない', async () => {
    await cleanupFeed(FEED.id);
    await ingestFeedArticles(FEED, [entry('a1'), entry('a2')], FETCHED1, null, { feedComplete: true });
    const { syncDeletedIds } = await ingestFeedArticles(FEED, [entry('a1')], FETCHED2, null, { feedComplete: false });
    expect((await rowsOfFeed(FEED.id)).length).toBe(2);
    expect(syncDeletedIds).toEqual([]);
  });

  it('設定がオフのフィードでは、完全な取得でも消さない', async () => {
    const offFeed = { id: 'sync-off-feed', title: 'Off', url: 'https://example.com/off.xml' };
    await cleanupFeed(offFeed.id);
    await ingestFeedArticles(offFeed, [entry('a1'), entry('a2')], FETCHED1, null, { feedComplete: true });
    await ingestFeedArticles(offFeed, [entry('a1')], FETCHED2, null, { feedComplete: true });
    expect((await rowsOfFeed(offFeed.id)).length).toBe(2);
  });

  it('取得集合が空なら消さない', async () => {
    await cleanupFeed(FEED.id);
    await ingestFeedArticles(FEED, [entry('a1')], FETCHED1, null, { feedComplete: true });
    const { syncDeletedIds } = await ingestFeedArticles(FEED, [], FETCHED2, null, { feedComplete: true });
    expect((await rowsOfFeed(FEED.id)).length).toBe(1);
    expect(syncDeletedIds).toEqual([]);
  });

  it('YouTube 由来のフィードでは、設定がオンでも消さない (サーバー管理のため)', async () => {
    const ytFeed = {
      id: 'sync-yt-feed',
      title: 'YT',
      url: 'https://www.youtube.com/channel/UCxNfaRC6MbAnwSR1Dqqv69A',
      syncDeletes: true,
    };
    await cleanupFeed(ytFeed.id);
    await ingestFeedArticles(ytFeed, [entry('a1'), entry('a2')], FETCHED1, null, { feedComplete: true });
    await ingestFeedArticles(ytFeed, [entry('a1')], FETCHED2, null, { feedComplete: true });
    expect((await rowsOfFeed(ytFeed.id)).length).toBe(2);
  });
});

describe('墓標 (掃除で消した既読記事の復活防止)', () => {
  const FEED = { id: 'tomb-feed', title: 'Tomb' };
  const FETCHED1 = '2026-11-14T01:00:00.000Z';
  const FETCHED2 = '2026-11-14T06:00:00.000Z';
  const READ_AT = '2026-11-14T02:00:00.000Z';
  const PRUNED_AT = '2026-11-14T03:00:00.000Z';
  const makeEntries = () => ['a1', 'a2'].map((g) => ({
    guid: g, title: `title-${g}`, link: `https://example.com/${g}`,
    publishedAt: '2026-11-13T00:00:00.000Z', summary: '', author: '',
  }));
  const rowsOfFeed = async () =>
    (await loadLocalArticles()).filter((a) => a.feed_id === FEED.id);
  const tombsOfFeed = async () =>
    (await loadLocalTombstones()).filter((t) => t.feed_id === FEED.id);
  const cleanup = async () => {
    await deleteLocalArticles((await rowsOfFeed()).map((a) => a.id));
    await deleteLocalTombstones((await tombsOfFeed()).map((t) => t.id));
  };

  it('既読→掃除 (墓標あり) →再取り込みで既読に戻り、墓標は消費される', async () => {
    await cleanup();
    await ingestFeedArticles(FEED, makeEntries(), FETCHED1, null);
    const target = (await rowsOfFeed()).find((a) => a.title === 'title-a1');
    await setLocalArticleRead(target.id, true, READ_AT);
    // App.vue の掃除と同じ手順: 墓標を書いてから記事を消す。
    const rows = await rowsOfFeed();
    await putLocalTombstones(planTombstones(rows.filter((a) => a.id === target.id), PRUNED_AT));
    await deleteLocalArticles([target.id]);
    expect((await rowsOfFeed()).length).toBe(1);
    expect((await tombsOfFeed()).length).toBe(1);

    await ingestFeedArticles(FEED, makeEntries(), FETCHED2, null);
    const back = (await rowsOfFeed()).find((a) => a.id === target.id);
    expect(back.is_read).toBe(true);
    expect(back.read_at).toBe(READ_AT);
    expect(await tombsOfFeed()).toEqual([]);
    await cleanup();
  });

  it('墓標が無ければ、消えた既読記事は未読で戻る (対照)', async () => {
    await cleanup();
    await ingestFeedArticles(FEED, makeEntries(), FETCHED1, null);
    const target = (await rowsOfFeed()).find((a) => a.title === 'title-a1');
    await setLocalArticleRead(target.id, true, READ_AT);
    await deleteLocalArticles([target.id]);

    await ingestFeedArticles(FEED, makeEntries(), FETCHED2, null);
    const back = (await rowsOfFeed()).find((a) => a.id === target.id);
    expect(back.is_read).toBe(false);
    await cleanup();
  });
});
