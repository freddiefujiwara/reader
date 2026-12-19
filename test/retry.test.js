import { describe, it, expect } from 'vitest';
import { withTimeout, withTimeoutRetry } from '../src/lib/retry.js';

describe('withTimeout', () => {
  it('制限時間内に終われば、その結果を返す', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000)).resolves.toBe(42);
  });

  it('元の promise の失敗はそのまま伝える', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 1000)).rejects.toThrow('boom');
  });

  it('制限時間を過ぎたら timeout で reject する', async () => {
    const never = new Promise(() => {});
    await expect(withTimeout(never, 10)).rejects.toThrow('timeout');
  });

  it('タイムアウト後に元の promise が終わっても結果は変わらない', async () => {
    let resolveLater;
    const slow = new Promise((resolve) => { resolveLater = resolve; });
    const result = withTimeout(slow, 10);
    await expect(result).rejects.toThrow('timeout');
    resolveLater(1);
    await expect(result).rejects.toThrow('timeout');
  });
});

describe('withTimeoutRetry', () => {
  it('1回目がタイムアウトしたら beforeRetry を挟んで読み直す', async () => {
    let calls = 0;
    let beforeRetryCalls = 0;
    const fn = () => {
      calls += 1;
      return calls === 1 ? new Promise(() => {}) : Promise.resolve('ok');
    };
    await expect(withTimeoutRetry(fn, 10, {
      beforeRetry: () => { beforeRetryCalls += 1; },
    })).resolves.toBe('ok');
    expect(calls).toBe(2);
    expect(beforeRetryCalls).toBe(1);
  });

  it('再試行も失敗したら打ち止めて、その失敗を伝える', async () => {
    let calls = 0;
    const fn = () => {
      calls += 1;
      return new Promise(() => {});
    };
    await expect(withTimeoutRetry(fn, 10)).rejects.toThrow('timeout');
    expect(calls).toBe(2);
  });
});
