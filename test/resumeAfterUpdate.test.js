// アプリ更新後のプレイヤー復元レコード (resumeAfterUpdate) の
// 単体テスト。保存・読み戻し・一度きりの消費 (take) と、壊れた
// 値への耐性を固定する。キュー復元用の ID 列 (queueIds /
// playedIds / historyIds) は、旧形式の記録 (列が無い) でも空配列
// として読み戻せること、不正な要素が落とされることも固定する。
import { describe, it, expect } from 'vitest';
import {
  resumeAfterUpdateKey,
  saveResumeAfterUpdate,
  loadResumeAfterUpdate,
  clearResumeAfterUpdate,
  takeResumeAfterUpdate,
} from '../src/lib/resumeAfterUpdate.js';

function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _map: m,
  };
}

describe('resumeAfterUpdateKey', () => {
  it('本番とステージングでキーが分かれる', () => {
    expect(resumeAfterUpdateKey({})).toBe('reader:resume-after-update:v1');
    expect(resumeAfterUpdateKey({ VITE_STAGING: '1' })).toBe('reader:resume-after-update:v1:staging');
    expect(resumeAfterUpdateKey({ VITE_STAGING: '0' })).toBe('reader:resume-after-update:v1');
  });
});

describe('save/load', () => {
  it('保存したレコードを読み戻せる', () => {
    const s = fakeStorage();
    saveResumeAfterUpdate(
      { episodeId: 'ep-1', position: 300, wasPlaying: true, savedAt: 1764546000000 },
      s,
      {}
    );
    expect(loadResumeAfterUpdate(s, {})).toEqual({
      episodeId: 'ep-1',
      position: 300,
      wasPlaying: true,
      savedAt: 1764546000000,
      queueIds: [],
      playedIds: [],
      historyIds: [],
    });
  });

  it('ID 列 (キュー・再生済み・履歴) を含めて保存・読み戻しできる', () => {
    const s = fakeStorage();
    saveResumeAfterUpdate(
      {
        episodeId: 'ep-1',
        position: 300,
        wasPlaying: true,
        savedAt: 1764546000000,
        queueIds: ['ep-1', 'ep-2', 'ep-3'],
        playedIds: ['ep-1'],
        historyIds: ['ep-2', 'ep-1'],
      },
      s,
      {}
    );
    const rec = loadResumeAfterUpdate(s, {});
    expect(rec.queueIds).toEqual(['ep-1', 'ep-2', 'ep-3']);
    expect(rec.playedIds).toEqual(['ep-1']);
    expect(rec.historyIds).toEqual(['ep-2', 'ep-1']);
  });

  it('ID 列の不正な値 (配列でない・文字列でない要素・重複・空文字列) は落とされる', () => {
    const s = fakeStorage();
    saveResumeAfterUpdate(
      {
        episodeId: 'ep-1',
        queueIds: 'ep-1,ep-2',
        playedIds: ['ep-1', 42, null, 'ep-1', '', 'ep-2'],
        historyIds: undefined,
      },
      s,
      {}
    );
    const rec = loadResumeAfterUpdate(s, {});
    expect(rec.queueIds).toEqual([]);
    expect(rec.playedIds).toEqual(['ep-1', 'ep-2']);
    expect(rec.historyIds).toEqual([]);
  });

  it('読み戻し側でも ID 列の不正な要素は落とされる', () => {
    const s = fakeStorage();
    s.setItem(
      'reader:resume-after-update:v1',
      JSON.stringify({
        episodeId: 'ep-1',
        position: 10,
        queueIds: ['ep-1', { id: 'ep-2' }, 'ep-2', 'ep-2'],
        playedIds: 7,
      })
    );
    const rec = loadResumeAfterUpdate(s, {});
    expect(rec.queueIds).toEqual(['ep-1', 'ep-2']);
    expect(rec.playedIds).toEqual([]);
    expect(rec.historyIds).toEqual([]);
  });

  it('旧形式の記録 (ID 列が無い) は空配列として読み戻せる', () => {
    const s = fakeStorage();
    s.setItem(
      'reader:resume-after-update:v1',
      JSON.stringify({ episodeId: 'ep-1', position: 10, wasPlaying: true, savedAt: 1764546000000 })
    );
    expect(loadResumeAfterUpdate(s, {})).toEqual({
      episodeId: 'ep-1',
      position: 10,
      wasPlaying: true,
      savedAt: 1764546000000,
      queueIds: [],
      playedIds: [],
      historyIds: [],
    });
  });

  it('ステージングで保存したレコードは本番キーでは読めない', () => {
    const s = fakeStorage();
    saveResumeAfterUpdate({ episodeId: 'ep-1', position: 10 }, s, { VITE_STAGING: '1' });
    expect(loadResumeAfterUpdate(s, {})).toBeNull();
    expect(loadResumeAfterUpdate(s, { VITE_STAGING: '1' }).episodeId).toBe('ep-1');
  });

  it('エピソード ID が無ければ保存しない', () => {
    const s = fakeStorage();
    saveResumeAfterUpdate({ position: 10 }, s, {});
    saveResumeAfterUpdate(null, s, {});
    expect(loadResumeAfterUpdate(s, {})).toBeNull();
  });

  it('位置が不正なら 0 に、wasPlaying は真偽に丸める', () => {
    const s = fakeStorage();
    saveResumeAfterUpdate({ episodeId: 'ep-1', position: -5, wasPlaying: 'yes' }, s, {});
    const rec = loadResumeAfterUpdate(s, {});
    expect(rec.position).toBe(0);
    expect(rec.wasPlaying).toBe(false);
    expect(Number.isFinite(rec.savedAt)).toBe(true);
  });

  it('壊れた JSON は null', () => {
    const s = fakeStorage();
    s.setItem('reader:resume-after-update:v1', '{not-json');
    expect(loadResumeAfterUpdate(s, {})).toBeNull();
  });

  it('エピソード ID の無い JSON は null', () => {
    const s = fakeStorage();
    s.setItem('reader:resume-after-update:v1', JSON.stringify({ position: 10 }));
    expect(loadResumeAfterUpdate(s, {})).toBeNull();
  });
});

describe('take/clear', () => {
  it('take は読んで消し、2回目は null', () => {
    const s = fakeStorage();
    saveResumeAfterUpdate({ episodeId: 'ep-9', position: 42, wasPlaying: false }, s, {});
    expect(takeResumeAfterUpdate(s, {}).episodeId).toBe('ep-9');
    expect(loadResumeAfterUpdate(s, {})).toBeNull();
    expect(takeResumeAfterUpdate(s, {})).toBeNull();
  });

  it('clear で消える', () => {
    const s = fakeStorage();
    saveResumeAfterUpdate({ episodeId: 'ep-9', position: 42 }, s, {});
    clearResumeAfterUpdate(s, {});
    expect(loadResumeAfterUpdate(s, {})).toBeNull();
  });

  it('レコードが無ければ take は null', () => {
    const s = fakeStorage();
    expect(takeResumeAfterUpdate(s, {})).toBeNull();
  });
});
