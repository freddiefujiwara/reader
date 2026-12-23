import { describe, it, expect, vi, afterEach } from 'vitest';
import { isStagingBuild, showStagingBanner } from '../src/staging-banner.js';
import { clearPlayerMediaSession, setPlayerMediaSession } from '../src/lib/mediaSession.js';
import { clearSession, loadSession, saveSession, sessionKey } from '../src/lib/session.js';
import { withRetry, withTimeout, withTimeoutRetry } from '../src/lib/retry.js';
import { API_URL } from '../src/config.js';

afterEach(() => {
  vi.restoreAllMocks();
  delete navigator.mediaSession;
  delete globalThis.MediaMetadata;
});

describe('staging banner', () => {
  it('detects staging builds', () => {
    expect(isStagingBuild({ VITE_STAGING: '1' })).toBe(true);
    expect(isStagingBuild({ VITE_STAGING: 'true' })).toBe(false);
    expect(isStagingBuild({})).toBe(false);
    expect(isStagingBuild(undefined)).toBe(false);
  });

  it('prepends a banner with staging links and a production link', () => {
    document.body.innerHTML = '<main id="app"></main>';
    const el = showStagingBanner();
    expect(document.body.firstChild).toBe(el);
    expect(el.textContent).toContain('STAGING');
    const links = [...el.querySelectorAll('a')];
    expect(links.length).toBeGreaterThan(1);
    expect(links[links.length - 1].textContent).toBe('本番');
  });
});

describe('media session', () => {
  const controls = () => ({
    play: vi.fn(),
    pause: vi.fn(),
    seek: vi.fn(),
    skipTrack: vi.fn(),
  });

  it('does nothing without a media session', () => {
    expect(() =>
      setPlayerMediaSession({ title: 't' }, controls()),
    ).not.toThrow();
    expect(() => clearPlayerMediaSession()).not.toThrow();
  });

  it('does nothing without MediaMetadata', () => {
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: { metadata: null, setActionHandler: vi.fn() },
    });
    setPlayerMediaSession({ title: 't' }, controls());
    expect(navigator.mediaSession.setActionHandler).not.toHaveBeenCalled();
  });

  it('registers handlers and clears metadata', () => {
    const actions = new Map();
    const session = {
      metadata: null,
      setActionHandler: (name, handler) => actions.set(name, handler),
    };
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: session });
    globalThis.MediaMetadata = class {
      constructor(init) {
        Object.assign(this, init);
      }
    };
    const c = controls();
    setPlayerMediaSession({ title: 'Episode', feedId: 'feed-1' }, c);
    expect(session.metadata).toMatchObject({ title: 'Episode', artist: 'feed-1' });
    actions.get('play')();
    actions.get('pause')();
    actions.get('seekbackward')();
    actions.get('seekforward')();
    actions.get('previoustrack')();
    actions.get('nexttrack')();
    expect(c.play).toHaveBeenCalled();
    expect(c.pause).toHaveBeenCalled();
    expect(c.seek).toHaveBeenCalledWith(-15);
    expect(c.seek).toHaveBeenCalledWith(30);
    expect(c.skipTrack).toHaveBeenCalledWith(-1);
    expect(c.skipTrack).toHaveBeenCalledWith(1);

    setPlayerMediaSession({ title: 'No feed' }, c);
    expect(session.metadata.artist).toBe('');

    clearPlayerMediaSession();
    expect(session.metadata).toBeNull();
  });

  it('swallows media session errors', () => {
    const session = {
      set metadata(value) {
        throw new Error('rejected');
      },
      setActionHandler: vi.fn(),
    };
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: session });
    globalThis.MediaMetadata = class {
      constructor(init) {
        Object.assign(this, init);
      }
    };
    expect(() => setPlayerMediaSession({ title: 't', feedTitle: 'f' }, controls())).not.toThrow();
    expect(() => clearPlayerMediaSession()).not.toThrow();
  });
});

describe('session storage failures', () => {
  const throwingStorage = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
    removeItem: () => {
      throw new Error('denied');
    },
  };

  it('separates staging and production keys', () => {
    expect(sessionKey({ VITE_STAGING: '1' })).toContain('staging');
    expect(sessionKey({})).not.toContain('staging');
  });

  it('swallows storage errors', () => {
    expect(() => saveSession({ token: 'dummy' }, throwingStorage)).not.toThrow();
    expect(loadSession(throwingStorage)).toBeNull();
    expect(() => clearSession(throwingStorage)).not.toThrow();
  });

  it('ignores empty sessions and fills defaults', () => {
    const store = new Map();
    const storage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    };
    saveSession(null, storage);
    saveSession({}, storage);
    expect(store.size).toBe(0);
    saveSession({ token: 'dummy' }, storage);
    expect(loadSession(storage)).toEqual({ token: 'dummy', role: 'owner', expiresAt: null });
    store.set(sessionKey({}), 'not json');
    expect(loadSession(storage)).toBeNull();
    store.set(sessionKey({}), JSON.stringify({ role: 'owner' }));
    expect(loadSession(storage)).toBeNull();
    store.set(sessionKey({}), 'null');
    expect(loadSession(storage)).toBeNull();
  });
});

describe('retry helpers', () => {
  it('withRetry returns immediately on success and rethrows by default', async () => {
    await expect(withRetry(async () => 42)).resolves.toBe(42);
    await expect(
      withRetry(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });

  it('withTimeoutRetry uses default options', async () => {
    await expect(withTimeoutRetry(async () => 'ok', 1000)).resolves.toBe('ok');
    let calls = 0;
    await expect(
      withTimeoutRetry(
        async () => {
          calls += 1;
          throw new Error('fail');
        },
        1000,
        { retries: 1 },
      ),
    ).rejects.toThrow('fail');
    expect(calls).toBe(2);
  });

  it('withTimeout rejects slow promises', async () => {
    await expect(withTimeout(new Promise(() => {}), 10)).rejects.toThrow('timeout');
    await expect(
      withTimeout(Promise.reject(new Error('nope')), 1000),
    ).rejects.toThrow('nope');
  });
});

describe('config', () => {
  it('API_URL is empty until CI substitutes the placeholder', () => {
    expect(API_URL).toBe('');
  });
});
