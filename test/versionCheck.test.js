import { describe, it, expect, vi } from 'vitest';
import {
  appRootUrl,
  buildReloadUrl,
  currentEntryScriptName,
  deployedEntryScriptName,
  detectNewVersion,
  extractEntryScriptName,
  versionStatus,
} from '../src/lib/versionCheck.js';

const BUILT_HTML = `<!DOCTYPE html>
<html lang="ja">
  <head>
    <link rel="stylesheet" crossorigin href="/reader/assets/index-DSIuULxX.css">
    <script type="module" crossorigin src="/reader/assets/index-AbC123xY.js"></script>
  </head>
  <body><div id="app"></div></body>
</html>`;

function docWithScripts(srcs) {
  const doc = new DOMParser().parseFromString('<!DOCTYPE html><html><head></head><body></body></html>', 'text/html');
  for (const src of srcs) {
    const s = doc.createElement('script');
    s.src = src;
    doc.head.appendChild(s);
  }
  return doc;
}

describe('extractEntryScriptName', () => {
  it('配信中 HTML からエントリ JS のファイル名を抜く', () => {
    expect(extractEntryScriptName(BUILT_HTML)).toBe('index-AbC123xY.js');
  });

  it('CSS のファイル名は拾わない', () => {
    expect(extractEntryScriptName('<link href="/reader/assets/index-DSIuULxX.css">')).toBeNull();
  });

  it('見つからなければ null', () => {
    expect(extractEntryScriptName('<html><body>なし</body></html>')).toBeNull();
    expect(extractEntryScriptName('')).toBeNull();
    expect(extractEntryScriptName(null)).toBeNull();
    expect(extractEntryScriptName(undefined)).toBeNull();
  });
});

describe('currentEntryScriptName / appRootUrl', () => {
  const doc = () =>
    docWithScripts([
      'https://accounts.google.com/gsi/client',
      'https://freddiefujiwara.com/reader/assets/index-AbC123xY.js',
    ]);

  it('document の script 要素から手元のファイル名を取る', () => {
    expect(currentEntryScriptName(doc())).toBe('index-AbC123xY.js');
  });

  it('エントリ JS の場所からアプリのルート URL を組み立てる', () => {
    expect(appRootUrl(doc())).toBe('https://freddiefujiwara.com/reader/');
  });

  it('ステージング (パスが深い) でもルートを組み立てる', () => {
    const staging = docWithScripts(['https://freddiefujiwara.com/reader/staging/assets/index-Zz9.js']);
    expect(currentEntryScriptName(staging)).toBe('index-Zz9.js');
    expect(appRootUrl(staging)).toBe('https://freddiefujiwara.com/reader/staging/');
  });

  it('エントリ JS が無ければどちらも null (開発・テスト環境)', () => {
    const dev = docWithScripts(['http://localhost:5173/src/main.js']);
    expect(currentEntryScriptName(dev)).toBeNull();
    expect(appRootUrl(dev)).toBeNull();
    expect(currentEntryScriptName(null)).toBeNull();
    expect(appRootUrl(null)).toBeNull();
  });
});

describe('deployedEntryScriptName', () => {
  it('no-store で取得してファイル名を返す', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, text: async () => BUILT_HTML }));
    await expect(deployedEntryScriptName('https://example.com/reader/', fetchImpl)).resolves.toBe('index-AbC123xY.js');
    expect(fetchImpl).toHaveBeenCalledWith('https://example.com/reader/', { cache: 'no-store' });
  });

  it('HTTP エラーは null', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, text: async () => '' }));
    await expect(deployedEntryScriptName('https://example.com/reader/', fetchImpl)).resolves.toBeNull();
  });

  it('取得が例外を投げたら null (静かに諦める)', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('network'); });
    await expect(deployedEntryScriptName('https://example.com/reader/', fetchImpl)).resolves.toBeNull();
  });

  it('URL が無ければ取得しない', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, text: async () => BUILT_HTML }));
    await expect(deployedEntryScriptName(null, fetchImpl)).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('versionStatus', () => {
  it('一致すれば current', () => {
    expect(versionStatus('index-A.js', 'index-A.js')).toBe('current');
  });

  it('食い違えば update', () => {
    expect(versionStatus('index-A.js', 'index-B.js')).toBe('update');
  });

  it('どちらか分からなければ unknown', () => {
    expect(versionStatus(null, 'index-B.js')).toBe('unknown');
    expect(versionStatus('index-A.js', null)).toBe('unknown');
    expect(versionStatus(null, null)).toBe('unknown');
  });
});

describe('detectNewVersion', () => {
  const doc = () => docWithScripts(['https://freddiefujiwara.com/reader/assets/index-AbC123xY.js']);

  it('配信中が新しければ true', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      text: async () => BUILT_HTML.replace('index-AbC123xY.js', 'index-New999.js'),
    }));
    await expect(detectNewVersion({ doc: doc(), fetchImpl })).resolves.toBe(true);
  });

  it('同じ版なら false', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, text: async () => BUILT_HTML }));
    await expect(detectNewVersion({ doc: doc(), fetchImpl })).resolves.toBe(false);
  });

  it('取得に失敗したら false (不明として静かに諦める)', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('offline'); });
    await expect(detectNewVersion({ doc: doc(), fetchImpl })).resolves.toBe(false);
  });

  it('手元の版が取れなければ取得せず false', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, text: async () => BUILT_HTML }));
    const dev = docWithScripts(['http://localhost:5173/src/main.js']);
    await expect(detectNewVersion({ doc: dev, fetchImpl })).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('buildReloadUrl', () => {
  it('同じパスに時刻クエリを付ける', () => {
    expect(buildReloadUrl({ pathname: '/reader/', hash: '' }, 1234567890)).toBe('/reader/?v=1234567890');
  });

  it('深いパスとハッシュを保つ', () => {
    expect(buildReloadUrl({ pathname: '/reader/個人/gmail', hash: '#share=abc' }, 42)).toBe(
      '/reader/個人/gmail?v=42#share=abc'
    );
  });
});
