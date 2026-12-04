// 音声抽出 (yt-audio) のクライアント側依頼のテスト。
// 固定したい振る舞い:
// - 計画は「実効スター付きで、音声URLが無いまたは stale な動画」
//   だけを対象にし、依頼済み (間隔内) は除く。
// - 依頼は X-Api-Token ヘッダー付きで <base>/yt-audio/<videoId> へ
//   出し、宛先・トークン未設定では何もしない。
// - 宛先・トークンは list 応答でサーバーから配られ、メモリにだけ
//   保持する (setAudioTriggerConfig)。未設定の間は発火しない。
// - 応答が返った分だけ依頼済みに記録し、失敗した分は次回に回す。
// - スター付け直後の即時依頼は、間隔を見ずに必ず撃ち、記録も更新する。
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  AUDIO_TRIGGER_REFIRE_MS,
  AUDIO_TRIGGER_SENT_KEY,
  audioTriggerConfig,
  fireAudioTrigger,
  fireAudioTriggerNow,
  normalizeAudioTriggerConfig,
  planAudioTriggers,
  pruneAudioTriggerSent,
  requestAudioTriggers,
  setAudioTriggerConfig,
} from '../src/lib/audioTrigger.js';

const NOW = Date.parse('2026-12-05T00:00:00.000Z');
const BASE = 'https://ze.example';
const TOKEN = 'test-token';

const view = (videoId, extra = {}) => ({
  id: 'art-' + videoId,
  feedId: 'yt-feed',
  link: 'https://www.youtube.com/watch?v=' + videoId,
  audioUrl: '',
  audioStale: false,
  starred: true,
  ...extra,
});

describe('planAudioTriggers', () => {
  it('スター付きで音声URLが無い動画が対象になる', () => {
    expect(planAudioTriggers([view('vidA0000001')], {}, NOW)).toEqual(['vidA0000001']);
  });

  it('音声URLが新鮮な動画は対象外', () => {
    const a = view('vidA0000001', { audioUrl: 'https://relay.example/vidA0000001', audioStale: false });
    expect(planAudioTriggers([a], {}, NOW)).toEqual([]);
  });

  it('音声URLがあっても stale なら対象になる', () => {
    const a = view('vidA0000001', { audioUrl: 'https://relay.example/vidA0000001', audioStale: true });
    expect(planAudioTriggers([a], {}, NOW)).toEqual(['vidA0000001']);
  });

  it('スター無し・YouTube でないリンクは対象外', () => {
    const unstarred = view('vidA0000001', { starred: false });
    const podcast = view('vidA0000002', { link: 'https://example.com/ep1' });
    expect(planAudioTriggers([unstarred, podcast], {}, NOW)).toEqual([]);
  });

  it('依頼済みで間隔内は除き、間隔を過ぎたら再び対象になる', () => {
    const a = view('vidA0000001');
    expect(planAudioTriggers([a], { vidA0000001: NOW - 1000 }, NOW)).toEqual([]);
    expect(planAudioTriggers([a], { vidA0000001: NOW - AUDIO_TRIGGER_REFIRE_MS }, NOW)).toEqual(['vidA0000001']);
  });

  it('同じ動画は1件にまとめ、上限で打ち切る', () => {
    const list = [view('vidA0000001'), view('vidA0000001'), view('vidB0000002'), view('vidC0000003')];
    expect(planAudioTriggers(list, {}, NOW, { max: 2 })).toEqual(['vidA0000001', 'vidB0000002']);
  });
});

describe('pruneAudioTriggerSent', () => {
  it('間隔を過ぎたエントリだけを落とす', () => {
    const sent = { fresh: NOW - 1000, old: NOW - AUDIO_TRIGGER_REFIRE_MS, broken: 'x' };
    expect(pruneAudioTriggerSent(sent, NOW)).toEqual({ fresh: NOW - 1000 });
  });
});

describe('fireAudioTrigger', () => {
  it('トークンヘッダー付きで yt-audio を叩く', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    const ok = await fireAudioTrigger('vidA0000001', { fetcher, base: BASE, token: TOKEN });
    expect(ok).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, opts] = fetcher.mock.calls[0];
    expect(url).toBe(BASE + '/yt-audio/vidA0000001');
    expect(opts.headers['X-Api-Token']).toBe(TOKEN);
  });

  it('宛先・トークン未設定では何もしない', async () => {
    const fetcher = vi.fn(async () => ({ ok: true }));
    expect(await fireAudioTrigger('vidA0000001', { fetcher, base: '', token: TOKEN })).toBe(false);
    expect(await fireAudioTrigger('vidA0000001', { fetcher, base: BASE, token: '' })).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('通信が失敗しても例外にせず false を返す', async () => {
    const fetcher = vi.fn(async () => { throw new TypeError('failed to fetch'); });
    expect(await fireAudioTrigger('vidA0000001', { fetcher, base: BASE, token: TOKEN })).toBe(false);
  });
});

describe('requestAudioTriggers', () => {
  function harness({ sent = {}, fetcher } = {}) {
    const store = { value: sent };
    return {
      store,
      deps: {
        fetcher: fetcher || vi.fn(async () => ({ ok: true, status: 200 })),
        base: BASE,
        token: TOKEN,
        nowMs: NOW,
        loadSent: async () => store.value,
        saveSent: async (value) => { store.value = value; },
      },
    };
  }

  it('計画ぶんを発火し、依頼済みに記録する', async () => {
    const { store, deps } = harness();
    const res = await requestAudioTriggers([view('vidA0000001'), view('vidB0000002')], deps);
    expect(res.fired).toEqual(['vidA0000001', 'vidB0000002']);
    expect(deps.fetcher).toHaveBeenCalledTimes(2);
    expect(store.value).toEqual({ vidA0000001: NOW, vidB0000002: NOW });
    expect(AUDIO_TRIGGER_SENT_KEY).toBe('audioTriggerSentV1');
  });

  it('失敗した分は記録せず、例外にもしない', async () => {
    const fetcher = vi.fn(async (url) => {
      if (url.includes('vidB0000002')) throw new TypeError('failed to fetch');
      return { ok: true, status: 200 };
    });
    const { store, deps } = harness({ fetcher });
    const res = await requestAudioTriggers([view('vidA0000001'), view('vidB0000002')], deps);
    expect(res.fired).toEqual(['vidA0000001']);
    expect(store.value).toEqual({ vidA0000001: NOW });
  });

  it('対象が無ければ発火も保存もしない', async () => {
    const { store, deps } = harness();
    const saveSent = vi.fn(deps.saveSent);
    const res = await requestAudioTriggers([view('vidA0000001', { starred: false })], { ...deps, saveSent });
    expect(res.fired).toEqual([]);
    expect(deps.fetcher).not.toHaveBeenCalled();
    expect(saveSent).not.toHaveBeenCalled();
    expect(store.value).toEqual({});
  });

  it('未設定 (宛先・トークンなし) では何もしない', async () => {
    const fetcher = vi.fn(async () => ({ ok: true }));
    const res = await requestAudioTriggers([view('vidA0000001')], {
      fetcher, base: '', token: '', nowMs: NOW,
      loadSent: async () => ({}), saveSent: async () => {},
    });
    expect(res.fired).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('サーバー配布の設定 (メモリ保持)', () => {
  afterEach(() => {
    setAudioTriggerConfig(null);
  });

  it('normalizeAudioTriggerConfig は揃った組だけを通す', () => {
    expect(normalizeAudioTriggerConfig({ baseUrl: 'https://ze.example/', token: ' token-1 ' }))
      .toEqual({ baseUrl: 'https://ze.example', token: 'token-1' });
    expect(normalizeAudioTriggerConfig({ baseUrl: 'https://ze.example' })).toBeNull();
    expect(normalizeAudioTriggerConfig({ token: 'token-1' })).toBeNull();
    expect(normalizeAudioTriggerConfig(null)).toBeNull();
    expect(normalizeAudioTriggerConfig(undefined)).toBeNull();
    expect(normalizeAudioTriggerConfig('https://ze.example')).toBeNull();
  });

  it('設定が無い間は発火しない', async () => {
    expect(audioTriggerConfig()).toBeNull();
    const fetcher = vi.fn(async () => ({ ok: true }));
    expect(await fireAudioTrigger('vidA0000001', { fetcher })).toBe(false);
    const res = await requestAudioTriggers([view('vidA0000001')], {
      fetcher, nowMs: NOW, loadSent: async () => ({}), saveSent: async () => {},
    });
    expect(res.fired).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('配られた設定で発火する (指定なしの呼び出し)', async () => {
    setAudioTriggerConfig({ baseUrl: BASE, token: TOKEN });
    expect(audioTriggerConfig()).toEqual({ baseUrl: BASE, token: TOKEN });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    expect(await fireAudioTrigger('vidA0000001', { fetcher })).toBe(true);
    const [url, opts] = fetcher.mock.calls[0];
    expect(url).toBe(BASE + '/yt-audio/vidA0000001');
    expect(opts.headers['X-Api-Token']).toBe(TOKEN);

    const res = await requestAudioTriggers([view('vidB0000002')], {
      fetcher, nowMs: NOW, loadSent: async () => ({}), saveSent: async () => {},
    });
    expect(res.fired).toEqual(['vidB0000002']);
  });

  it('設定が外れたら (読み取り専用など) 再び発火しない', async () => {
    setAudioTriggerConfig({ baseUrl: BASE, token: TOKEN });
    setAudioTriggerConfig(undefined);
    expect(audioTriggerConfig()).toBeNull();
    const fetcher = vi.fn(async () => ({ ok: true }));
    expect(await fireAudioTrigger('vidA0000001', { fetcher })).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('呼び出し側の明示指定が保持中の設定より優先される', async () => {
    setAudioTriggerConfig({ baseUrl: BASE, token: TOKEN });
    const fetcher = vi.fn(async () => ({ ok: true }));
    expect(await fireAudioTrigger('vidA0000001', { fetcher, base: '', token: '' })).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('fireAudioTriggerNow', () => {
  it('間隔を見ずにその場で撃ち、記録を更新する', async () => {
    const store = { value: { vidA0000001: NOW - 1000 } };
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    const ok = await fireAudioTriggerNow(view('vidA0000001'), {
      fetcher, base: BASE, token: TOKEN, nowMs: NOW,
      loadSent: async () => store.value,
      saveSent: async (value) => { store.value = value; },
    });
    expect(ok).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(store.value).toEqual({ vidA0000001: NOW });
  });

  it('YouTube でない記事は撃たない', async () => {
    const fetcher = vi.fn(async () => ({ ok: true }));
    const ok = await fireAudioTriggerNow(
      { link: 'https://example.com/ep1' },
      { fetcher, base: BASE, token: TOKEN, nowMs: NOW, loadSent: async () => ({}), saveSent: async () => {} }
    );
    expect(ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
