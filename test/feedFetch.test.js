import { describe, it, expect, vi } from 'vitest';
import { proxyUrl, fetchFeedXml, fetchOneFeed, fetchAllFeeds, planFetchOrder, fetchPlanForRecord, applyFetchOutcome, FETCH_MODE_REPROBE_MS, URL_FETCH_API_URL, URL_FETCH_TOKEN, setFallbackProxyToken, getFallbackProxyToken } from '../src/lib/feedFetch.js';

const XML = '<rss version="2.0"><channel><item><title>t1</title><link>https://example.com/1</link></item></channel></rss>';

function okFetcher(content = XML) {
  return vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ url: 'x', content, error: null }) }));
}

describe('proxyUrl', () => {
  it('fetchUrl を u パラメータにエンコードする', () => {
    expect(proxyUrl('https://example.com/feed?a=1&b=2', 'https://proxy.invalid/exec'))
      .toBe('https://proxy.invalid/exec?u=https%3A%2F%2Fexample.com%2Ffeed%3Fa%3D1%26b%3D2');
  });
  it('既定のプロキシは url-fetch-gas の /exec', () => {
    expect(proxyUrl('https://example.com/f')).toContain(URL_FETCH_API_URL);
  });
});

describe('fetchFeedXml', () => {
  it('content を返す', async () => {
    await expect(fetchFeedXml('https://example.com/f', { fetcher: okFetcher() })).resolves.toBe(XML);
  });
  it('応答が固まったらタイムアウトで打ち切り、再試行しない', async () => {
    const fetcher = vi.fn((url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => {
        const e = new Error('The operation was aborted');
        e.name = 'AbortError';
        reject(e);
      });
    }));
    await expect(fetchFeedXml('https://example.com/f', { fetcher, timeoutMs: 10, retryDelayMs: 0 }))
      .rejects.toThrow('aborted');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('error が入っていたら投げる', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ url: 'x', content: null, error: 'HTTP 404' }) }));
    await expect(fetchFeedXml('https://example.com/f', { fetcher })).rejects.toThrow('HTTP 404');
  });
  it('メイン側が上限エラーなら予備プロキシへ落とす', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ url: 'x', content: null, error: 'Exception: Service invoked too many times for one day: urlfetch.' }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, status: 200, content: XML }) });
    await expect(fetchFeedXml('https://example.com/f', { fetcher, fallbackToken: 'fallback-token' })).resolves.toBe(XML);
    expect(fetcher.mock.calls[1][0]).toContain('token=fallback-token');
    expect(fetcher.mock.calls[1][0]).toContain('&url=');
  });
  it('GASから取得して設定したトークンで予備プロキシへ落とす', async () => {
    setFallbackProxyToken('delivered-token');
    try {
      expect(getFallbackProxyToken()).toBe('delivered-token');
      const fetcher = vi.fn()
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ url: 'x', content: null, error: 'quota' }) })
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, status: 200, content: XML }) });
      await expect(fetchFeedXml('https://example.com/f', { fetcher })).resolves.toBe(XML);
      expect(fetcher.mock.calls[1][0]).toContain('token=' + 'delivered-token');
    } finally {
      setFallbackProxyToken('');
    }
    expect(getFallbackProxyToken()).toBe('');
  });
  it('予備トークン未設定ならメイン側のエラーをそのまま投げる', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ url: 'x', content: null, error: 'quota' }) }));
    await expect(fetchFeedXml('https://example.com/f', { fetcher, fallbackToken: '' })).rejects.toThrow('quota');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('HTTP エラーはステータス付きで投げ、再試行しない', async () => {
    const fetcher = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    await expect(fetchFeedXml('https://example.com/f', { fetcher, retryDelayMs: 0 })).rejects.toThrow('HTTP 500');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('ネットワーク失敗 (TypeError) は1回だけ再試行する', async () => {
    let calls = 0;
    const fetcher = vi.fn(async () => {
      calls++;
      if (calls === 1) throw new TypeError('Load failed');
      return { ok: true, status: 200, json: async () => ({ url: 'x', content: XML, error: null }) };
    });
    await expect(fetchFeedXml('https://example.com/f', { fetcher, retryDelayMs: 0 })).resolves.toBe(XML);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('fetchOneFeed / fetchAllFeeds', () => {
  const feeds = [
    { id: 'a', url: 'https://example.com/a.xml', fetchUrl: 'https://example.com/a.xml' },
    { id: 'b', url: 'https://example.com/b.xml' },
    { id: 'c', url: 'https://example.com/c.xml', fetchUrl: 'https://reader-gas.invalid/exec?rss=c' },
  ];
  function routerFetcher() {
    return vi.fn(async (url) => {
      const target = decodeURIComponent(url.split('?u=')[1]);
      if (target.includes('b.xml')) {
        return { ok: true, status: 200, json: async () => ({ url: target, content: null, error: 'boom' }) };
      }
      return { ok: true, status: 200, json: async () => ({ url: target, content: XML, error: null }) };
    });
  }
  it('fetchOneFeed は fetchUrl を優先し、エントリまで変換する', async () => {
    const result = await fetchOneFeed(feeds[2], { fetcher: routerFetcher() });
    expect(result.ok).toBe(true);
    expect(result.entries.length).toBe(1);
    expect(result.entries[0].title).toBe('t1');
  });
  it('失敗したフィードは ok:false で返り、他は入力順のまま', async () => {
    const results = await fetchAllFeeds(feeds, { fetcher: routerFetcher() });
    expect(results.map((r) => [r.feed.id, r.ok])).toEqual([['a', true], ['b', false], ['c', true]]);
    expect(results[1].entries).toEqual([]);
  });
  it('内容ハッシュが前回と一致したら、パースを省いて unchanged で返す', async () => {
    const first = await fetchOneFeed(feeds[0], { fetcher: routerFetcher() });
    expect(first.ok).toBe(true);
    expect(first.unchanged).toBe(false);
    expect(first.contentHash).toMatch(/^[0-9a-f]{64}$/);
    const second = await fetchOneFeed(feeds[0], {
      fetcher: routerFetcher(),
      contentHashFor: (feed) => (feed.id === 'a'
        ? { hash: first.contentHash, url: 'https://example.com/a.xml' }
        : null),
    });
    expect(second.ok).toBe(true);
    expect(second.unchanged).toBe(true);
    expect(second.entries).toEqual([]);
    expect(second.contentHash).toBe(first.contentHash);
  });
  it('ハッシュが違えば通常どおりパースし、URL が違えばハッシュが同じでもパースする', async () => {
    const first = await fetchOneFeed(feeds[0], { fetcher: routerFetcher() });
    const otherHash = await fetchOneFeed(feeds[0], {
      fetcher: routerFetcher(),
      contentHashFor: () => ({ hash: '0'.repeat(64), url: 'https://example.com/a.xml' }),
    });
    expect(otherHash.unchanged).toBe(false);
    expect(otherHash.entries.length).toBe(1);
    const otherUrl = await fetchOneFeed(feeds[0], {
      fetcher: routerFetcher(),
      contentHashFor: () => ({ hash: first.contentHash, url: 'https://example.com/moved.xml' }),
    });
    expect(otherUrl.unchanged).toBe(false);
    expect(otherUrl.entries.length).toBe(1);
  });
  it('空のフィード一覧では空配列', async () => {
    await expect(fetchAllFeeds([], { fetcher: routerFetcher() })).resolves.toEqual([]);
  });
});

describe('パースの合間にメインスレッドへ制御を返す', () => {
  it('即時に返る取得でも、fetchAllFeeds の完了前にタイマーが処理される', async () => {
    // パースがマイクロタスクの連鎖だけで進むと、背景更新の間は
    // タップ等のタスクが一切処理されず「既読ボタンの効きが悪い」
    // 体感になる。パースごとにメインスレッドへ制御を返すことで、
    // 先に登録した 0ms タイマーが完了前に処理されることを固定する。
    let resolved = false;
    let timerFiredBeforeResolve = false;
    setTimeout(() => { if (!resolved) timerFiredBeforeResolve = true; }, 0);
    const feeds = [0, 1, 2].map((i) => ({
      id: `y${i}`,
      url: `https://example.com/y${i}.xml`,
      fetchUrl: `https://example.com/y${i}.xml`,
    }));
    const results = await fetchAllFeeds(feeds, { fetcher: okFetcher(), retryDelayMs: 0 });
    resolved = true;
    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    expect(timerFiredBeforeResolve).toBe(true);
  });
});

describe('fetchAllFeeds の同時実行数', () => {
  it('同時実行は6件までに抑え、完了が前後しても結果は入力順で返る', async () => {
    const feeds = Array.from({ length: 10 }, (_, i) => ({
      id: `f${i}`,
      url: `https://example.com/f${i}.xml`,
      fetchUrl: `https://example.com/f${i}.xml`,
    }));
    let inFlight = 0;
    let maxInFlight = 0;
    const fetcher = vi.fn(async (url) => {
      const target = decodeURIComponent(url.split('?u=')[1]);
      const n = Number(target.match(/f(\d+)\.xml/)[1]);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // 後ろのフィードほど早く終わらせ、完了順を入力順とずらす。
      await new Promise((r) => setTimeout(r, (10 - n) * 5));
      inFlight--;
      const xml = `<rss version="2.0"><channel><item><title>T${n}</title><link>https://example.com/${n}</link></item></channel></rss>`;
      return { ok: true, status: 200, json: async () => ({ url: target, content: xml, error: null }) };
    });
    const results = await fetchAllFeeds(feeds, { fetcher, retryDelayMs: 0 });
    expect(maxInFlight).toBeLessThanOrEqual(6);
    expect(results.map((r) => r.feed.id)).toEqual(feeds.map((f) => f.id));
    expect(results.map((r) => r.entries[0].title)).toEqual(feeds.map((_, i) => `T${i}`));
  });
});

describe('url-fetch-gas のトークン認証', () => {
  it('テスト環境では VITE_URL_FETCH_TOKEN が未設定で、既定では token を付けない', () => {
    expect(URL_FETCH_TOKEN).toBe('');
    expect(proxyUrl('https://example.com/f', 'https://proxy.invalid/exec')).not.toContain('token=');
  });
  it('トークンがある場合は token パラメータを付ける (値はエンコードする)', () => {
    expect(proxyUrl('https://example.com/feed?a=1', 'https://proxy.invalid/exec', 'tok en/+'))
      .toBe('https://proxy.invalid/exec?u=https%3A%2F%2Fexample.com%2Ffeed%3Fa%3D1&token=tok%20en%2F%2B');
  });
  it('トークンが空文字なら token パラメータを付けない', () => {
    expect(proxyUrl('https://example.com/f', 'https://proxy.invalid/exec', ''))
      .toBe('https://proxy.invalid/exec?u=https%3A%2F%2Fexample.com%2Ff');
  });
  it('fetchFeedXml はトークンをプロキシ URL に載せて送る', async () => {
    const fetcher = okFetcher();
    await expect(fetchFeedXml('https://example.com/f', { fetcher, token: 'abc123' })).resolves.toBe(XML);
    const sent = fetcher.mock.calls[0][0];
    expect(sent).toContain('?u=https%3A%2F%2Fexample.com%2Ff');
    expect(sent).toContain('&token=abc123');
  });
  it('fetchFeedXml はトークン未指定なら token パラメータを送らない', async () => {
    const fetcher = okFetcher();
    await fetchFeedXml('https://example.com/f', { fetcher });
    expect(fetcher.mock.calls[0][0]).not.toContain('token=');
  });
  it('fetchOneFeed 経由でもトークンが伝わる', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ url: 'x', content: XML, error: null }) }));
    const result = await fetchOneFeed({ id: 'a', url: 'https://example.com/a.xml' }, { fetcher, token: 'zzz' });
    expect(result.ok).toBe(true);
    expect(fetcher.mock.calls[0][0]).toContain('&token=zzz');
  });
});

describe('fetchFeedXml の境界', () => {
  it('content が空なら empty_content を投げ、再試行しない', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ url: 'x', content: '', error: null }) }));
    await expect(fetchFeedXml('https://example.com/f', { fetcher, retryDelayMs: 0 })).rejects.toThrow('empty_content');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('TypeError が続く場合は2回で諦めて投げる', async () => {
    const fetcher = vi.fn(async () => { throw new TypeError('Load failed'); });
    await expect(fetchFeedXml('https://example.com/f', { fetcher, retryDelayMs: 0 })).rejects.toThrow(TypeError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('取得方式の学習 (直接 / プロキシ)', () => {
  // 直接 (生 URL) とプロキシ (?u= 付き) で応答の形が違うフェイク。
  // direct はテキスト、proxy は JSON を返す。
  function dualFetcher({ direct = 'ok', proxy = 'ok' } = {}) {
    return vi.fn(async (url) => {
      if (url.includes('?u=')) {
        if (proxy === 'fail') throw new TypeError('Load failed');
        return { ok: true, status: 200, json: async () => ({ url: 'x', content: XML, error: null }) };
      }
      if (direct === 'fail') throw new TypeError('Load failed');
      if (direct === 'http500') return { ok: false, status: 500, text: async () => 'err' };
      return { ok: true, status: 200, text: async () => XML };
    });
  }
  const feed = { id: 'a', url: 'https://example.com/a.xml' };
  const kinds = (fetcher) => fetcher.mock.calls.map((c) => (c[0].includes('?u=') ? 'proxy' : 'direct'));

  it('planFetchOrder: proxy 印のときだけプロキシを先にし、再探査では直接を先にする', () => {
    expect(planFetchOrder('proxy', false)).toEqual(['proxy', 'direct']);
    expect(planFetchOrder('proxy', true)).toEqual(['direct', 'proxy']);
    expect(planFetchOrder('direct', false)).toEqual(['direct', 'proxy']);
    expect(planFetchOrder('', false)).toEqual(['direct', 'proxy']);
    expect(planFetchOrder(null, false)).toEqual(['direct', 'proxy']);
  });

  it('fetchPlanForRecord: proxy 印で再探査間隔が空いたら probe になる', () => {
    const now = Date.parse('2026-12-05T00:00:00.000Z');
    expect(fetchPlanForRecord(null, now)).toEqual({ mode: '', probe: false });
    expect(fetchPlanForRecord({ mode: 'direct', lastDirectAt: '' }, now)).toEqual({ mode: 'direct', probe: false });
    const fresh = new Date(now - FETCH_MODE_REPROBE_MS + 1000).toISOString();
    expect(fetchPlanForRecord({ mode: 'proxy', lastDirectAt: fresh }, now)).toEqual({ mode: 'proxy', probe: false });
    const stale = new Date(now - FETCH_MODE_REPROBE_MS).toISOString();
    expect(fetchPlanForRecord({ mode: 'proxy', lastDirectAt: stale }, now)).toEqual({ mode: 'proxy', probe: true });
    // 直接を試した記録が無ければ再探査する。
    expect(fetchPlanForRecord({ mode: 'proxy', lastDirectAt: '' }, now)).toEqual({ mode: 'proxy', probe: true });
  });

  it('applyFetchOutcome: 確定した経路で印を更新し、直接を試した時刻を残す', () => {
    const iso = '2026-12-05T00:00:00.000Z';
    expect(applyFetchOutcome(null, { fetchMode: 'direct', directAttempted: true }, iso))
      .toEqual({ mode: 'direct', lastDirectAt: iso });
    expect(applyFetchOutcome({ mode: 'direct', lastDirectAt: 'x' }, { fetchMode: 'proxy', directAttempted: true }, iso))
      .toEqual({ mode: 'proxy', lastDirectAt: iso });
    // 確定しなかった (プロキシ先行で成功) 場合は印を変えない。
    expect(applyFetchOutcome({ mode: 'proxy', lastDirectAt: 'x' }, { fetchMode: null, directAttempted: false }, iso))
      .toEqual({ mode: 'proxy', lastDirectAt: 'x' });
    // 両方失敗でも、直接を試した時刻だけは進む。
    expect(applyFetchOutcome({ mode: 'proxy', lastDirectAt: 'x' }, { fetchMode: null, directAttempted: true }, iso))
      .toEqual({ mode: 'proxy', lastDirectAt: iso });
  });

  it('直接が成功したらプロキシは叩かず、fetchMode は direct になる', async () => {
    const fetcher = dualFetcher();
    const result = await fetchOneFeed(feed, { fetcher, fetchPlanFor: () => ({ mode: '', probe: false }) });
    expect(result.ok).toBe(true);
    expect(result.entries.length).toBe(1);
    expect(result.fetchMode).toBe('direct');
    expect(result.directAttempted).toBe(true);
    expect(kinds(fetcher)).toEqual(['direct']);
  });

  it('直接が失敗してプロキシが成功したら fetchMode は proxy になる', async () => {
    const fetcher = dualFetcher({ direct: 'fail' });
    const result = await fetchOneFeed(feed, { fetcher, fetchPlanFor: () => ({ mode: '', probe: false }), retryDelayMs: 0 });
    expect(result.ok).toBe(true);
    expect(result.fetchMode).toBe('proxy');
    expect(kinds(fetcher)).toEqual(['direct', 'proxy']);
  });

  it('直接が HTTP エラーでもプロキシへフォールバックする', async () => {
    const fetcher = dualFetcher({ direct: 'http500' });
    const result = await fetchOneFeed(feed, { fetcher, fetchPlanFor: () => ({ mode: 'direct', probe: false }), retryDelayMs: 0 });
    expect(result.ok).toBe(true);
    expect(result.fetchMode).toBe('proxy');
    expect(kinds(fetcher)).toEqual(['direct', 'proxy']);
  });

  it('proxy 印ではプロキシを先に試し、成功したら印は確定しない (null)', async () => {
    const fetcher = dualFetcher();
    const result = await fetchOneFeed(feed, { fetcher, fetchPlanFor: () => ({ mode: 'proxy', probe: false }) });
    expect(result.ok).toBe(true);
    expect(result.fetchMode).toBe(null);
    expect(result.directAttempted).toBe(false);
    expect(kinds(fetcher)).toEqual(['proxy']);
  });

  it('proxy 印でもプロキシが失敗したら直接へフォールバックし、成功すれば direct になる', async () => {
    const fetcher = dualFetcher({ proxy: 'fail' });
    const result = await fetchOneFeed(feed, { fetcher, fetchPlanFor: () => ({ mode: 'proxy', probe: false }), retryDelayMs: 0 });
    expect(result.ok).toBe(true);
    expect(result.fetchMode).toBe('direct');
    expect(kinds(fetcher)).toEqual(['proxy', 'proxy', 'direct']);
  });

  it('再探査 (probe) では proxy 印でも直接を先に試す', async () => {
    const fetcher = dualFetcher();
    const result = await fetchOneFeed(feed, { fetcher, fetchPlanFor: () => ({ mode: 'proxy', probe: true }) });
    expect(result.ok).toBe(true);
    expect(result.fetchMode).toBe('direct');
    expect(kinds(fetcher)).toEqual(['direct']);
  });

  it('両方失敗したら ok:false で、印は確定せず直接試行の事実だけが残る', async () => {
    const fetcher = dualFetcher({ direct: 'fail', proxy: 'fail' });
    const result = await fetchOneFeed(feed, { fetcher, fetchPlanFor: () => ({ mode: '', probe: false }), retryDelayMs: 0 });
    expect(result.ok).toBe(false);
    expect(result.fetchMode).toBe(null);
    expect(result.directAttempted).toBe(true);
  });

  it('計画が無くフィードに印も無ければ、従来どおりプロキシのみで取る', async () => {
    const fetcher = dualFetcher();
    const result = await fetchOneFeed(feed, { fetcher });
    expect(result.ok).toBe(true);
    expect(result.fetchMode).toBe(null);
    expect(kinds(fetcher)).toEqual(['proxy']);
  });

  it('計画が無くてもフィードの印 (fetchMode) があればその順で取る', async () => {
    const fetcher = dualFetcher();
    const result = await fetchOneFeed({ ...feed, fetchMode: 'proxy' }, { fetcher });
    expect(result.ok).toBe(true);
    expect(kinds(fetcher)).toEqual(['proxy']);
    const fetcher2 = dualFetcher();
    const result2 = await fetchOneFeed({ ...feed, fetchMode: 'direct' }, { fetcher: fetcher2 });
    expect(result2.ok).toBe(true);
    expect(result2.fetchMode).toBe('direct');
    expect(kinds(fetcher2)).toEqual(['direct']);
  });
});
