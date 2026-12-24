// アプリ切り替え (案A: 9点ボタン→シート) のテスト。
// 表示条件 (オーナーのみ)、本番/ステージングのリンク生成、
// 現在アプリ判定、新しいタブで開くこと、シートの開閉を固定する。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  APP_LINKS,
  applyAppOrder,
  appIdOf,
  appLinksFor,
  isCurrentApp,
  mountAppSwitcher,
  shouldShowAppSwitcher,
} from '../src/app-switcher.js';

describe('shouldShowAppSwitcher', () => {
  it('owner のときだけ出す', () => {
    expect(shouldShowAppSwitcher({ role: 'owner' })).toBe(true);
  });
  it('共有リンク (readonly) とログイン前は出さない', () => {
    expect(shouldShowAppSwitcher({ role: 'readonly' })).toBe(false);
    expect(shouldShowAppSwitcher(null)).toBe(false);
    expect(shouldShowAppSwitcher(undefined)).toBe(false);
  });
});

describe('appLinksFor', () => {
  it('17件を利用頻度順の既定並びで返し、トップは無くリーダーが最後にある', () => {
    const links = appLinksFor();
    expect(links).toHaveLength(17);
    expect(links.map((l) => l.name)).toEqual([
      'AI', 'ホワイトボード', 'タスク', 'Gmail',
      'ブログ', '健康', '資産', 'アラーム',
      '学习', 'SNS Analytics', 'ツイート', '音楽管理',
      '持ち物', '在席', '構成図', 'バケットリスト',
      'リーダー',
    ]);
    expect(links[0].href).toBe('/ai/');
    expect(links.find((l) => l.name === 'トップ')).toBeUndefined();
    expect(links.find((l) => l.name === '構成図').href).toBe('/portfolio-treemap/');
    expect(links.find((l) => l.name === '在席').href).toBe('/presence/');
    expect(links[1].href).toBe('/whiteboard/');
    expect(links[1].iconHref).toBe('/whiteboard/icon-192.png');
    expect(links[1].initial).toBe('板');
    expect(links[links.length - 1].name).toBe('リーダー');
    expect(links[links.length - 1].href).toBe('/reader/');
  });

  it('アイコンは同一オリジン絶対パスで、ブログだけ apple-touch-icon', () => {
    const links = appLinksFor();
    expect(links.find((l) => l.name === 'ブログ').iconHref).toBe('/blog/apple-touch-icon.png');
    expect(links.find((l) => l.name === '健康').iconHref).toBe('/health/icon-192.png');
  });

  it('ステージングでは同士へ遷移する', () => {
    const links = appLinksFor({ staging: true });
    expect(links.find((l) => l.name === 'ブログ').href).toBe('/blog/staging/');
    // 構成図はステージングが無いので本番へ開く
    expect(links.find((l) => l.name === '構成図').href).toBe('/portfolio-treemap/');
    expect(links.find((l) => l.name === '資産').href).toBe('/asset/staging/');
    expect(links.find((l) => l.name === '資産').iconHref).toBe('/asset/staging/icon-192.png');
    expect(links.find((l) => l.name === '在席').href).toBe('/presence/staging/');
    expect(links.find((l) => l.name === 'ホワイトボード').href).toBe('/whiteboard/staging/');
  });

  it('現在アプリに current が付く', () => {
    const links = appLinksFor({ currentPath: '/reader/すべて' });
    expect(links.find((l) => l.name === 'リーダー').current).toBe(true);
    expect(links.filter((l) => l.current)).toHaveLength(1);
  });
});

describe('appLinksFor overrides', () => {
  it('上書きがあるアプリだけ href が差し替わり、アイコンは従来パス', () => {
    const links = appLinksFor({ overrides: { 'portfolio-treemap': 'https://example.com/state' } });
    const treemap = links.find((l) => l.name === '構成図');
    expect(treemap.href).toBe('https://example.com/state');
    expect(treemap.iconHref).toBe('/portfolio-treemap/icon-192.png');
    expect(links.find((l) => l.name === '資産').href).toBe('/asset/');
  });
  it('在席の上書き (マジックリンク) だけ href が差し替わる', () => {
    const links = appLinksFor({ overrides: { presence: 'https://freddiefujiwara.com/presence/DUMMY' } });
    const presence = links.find((l) => l.name === '在席');
    expect(presence.href).toBe('https://freddiefujiwara.com/presence/DUMMY');
    expect(presence.iconHref).toBe('/presence/icon-192.png');
    expect(links.find((l) => l.name === 'タスク').href).toBe('/tasks/');
  });
  it('未受信・不正な上書きでは従来URLのまま', () => {
    for (const overrides of [null, undefined, {}, { 'portfolio-treemap': 'http://example.com/' }, { 'portfolio-treemap': 42 }]) {
      const links = appLinksFor({ overrides });
      expect(links.find((l) => l.name === '構成図').href).toBe('/portfolio-treemap/');
      expect(links.find((l) => l.name === '在席').href).toBe('/presence/');
    }
  });
  it('外部アプリは正しいホスト・非空の秘密パスがあるときだけ表示する', () => {
    const overrides = { ha: 'https://ha.ze.gs/DUMMY_HA', tv: 'https://tv.ze.gs/DUMMY_TV' };
    for (const staging of [false, true]) {
      const links = appLinksFor({ overrides, staging, order: ['tv', 'ha'] });
      expect(links.slice(0, 2).map((l) => l.href)).toEqual([overrides.tv, overrides.ha]);
      expect(links.slice(0, 2).every((l) => l.iconHref.startsWith('data:image/svg+xml,'))).toBe(true);
      expect(links).toHaveLength(19);
    }
    for (const ha of ['https://ha.ze.gs/', 'https://tv.ze.gs/DUMMY', 'http://ha.ze.gs/DUMMY', 'https://ha.ze.gs.evil.example/DUMMY', 'https://ha.ze.gs/DUMMY?x=1']) {
      expect(appLinksFor({ overrides: { ha } }).find((l) => l.name === 'ha.ze.gs')).toBeUndefined();
    }
    expect(appLinksFor({ overrides: { tv: overrides.tv } }).find((l) => l.name === 'tv.ze.gs').href).toBe(overrides.tv);
  });

  it('外部アプリのリンクは新しいタブでリファラーなしで開く', () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    const dispose = mountAppSwitcher(button, { overrides: { ha: 'https://ha.ze.gs/DUMMY' } });
    button.click();
    const link = [...document.querySelectorAll('.app-switcher-item')].find((a) => a.textContent === 'ha.ze.gs');
    expect(link.href).toBe('https://ha.ze.gs/DUMMY');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    dispose();
  });

  it('シート表示時に overrides 関数が読まれる', () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    const dispose = mountAppSwitcher(button, {
      currentPath: '/reader/',
      overrides: () => ({ 'portfolio-treemap': 'https://example.com/state' }),
    });
    button.click();
    const items = [...document.querySelectorAll('.app-switcher-item')];
    expect(items.find((a) => a.textContent.includes('構成図')).href).toBe('https://example.com/state');
    dispose();
  });
});

describe('isCurrentApp', () => {
  it('トップは完全一致だけ', () => {
    expect(isCurrentApp('/', '/')).toBe(true);
    expect(isCurrentApp('/staging/', '/')).toBe(true);
    expect(isCurrentApp('/reader/', '/')).toBe(false);
  });
  it('末尾スラッシュ無しと深いパス・ステージングでも判定できる', () => {
    expect(isCurrentApp('/reader', '/reader/')).toBe(true);
    expect(isCurrentApp('/reader/admin', '/reader/')).toBe(true);
    expect(isCurrentApp('/reader/staging/', '/reader/')).toBe(true);
    expect(isCurrentApp('/readers/', '/reader/')).toBe(false);
    expect(isCurrentApp('', '/reader/')).toBe(false);
  });
});

describe('mountAppSwitcher', () => {
  let button;
  let dispose;

  beforeEach(() => {
    document.body.innerHTML = '';
    button = document.createElement('button');
    document.body.appendChild(button);
  });

  afterEach(() => {
    if (dispose) dispose();
    dispose = null;
  });

  it('9点ボタンになり、押すとシートが開いて新しいタブ用リンクが並ぶ', () => {
    dispose = mountAppSwitcher(button, { currentPath: '/reader/' });
    expect(button.getAttribute('aria-label')).toBe('アプリを切り替える');
    expect(button.querySelectorAll('.app-switcher-dots i')).toHaveLength(9);

    button.click();
    const sheet = document.querySelector('.app-switcher-sheet');
    expect(sheet).not.toBeNull();
    expect(sheet.textContent).toContain('新しいタブで開きます（再生は続きます）');
    const items = sheet.querySelectorAll('.app-switcher-item');
    expect(items).toHaveLength(17);
    for (const item of items) {
      expect(item.target).toBe('_blank');
      expect(item.rel).toContain('noopener');
    }
    const current = sheet.querySelector('.app-switcher-item.is-current');
    expect(current.textContent).toContain('リーダー');
    expect(current.getAttribute('aria-current')).toBe('page');
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('現在アプリを押しても遷移せずシートが閉じる', () => {
    dispose = mountAppSwitcher(button, { currentPath: '/reader/' });
    button.click();
    const current = document.querySelector('.app-switcher-item.is-current');
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    current.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(document.querySelector('.app-switcher-sheet')).toBeNull();
  });

  it('外側タップと Esc で閉じる', () => {
    dispose = mountAppSwitcher(button, { currentPath: '/reader/' });
    button.click();
    document.querySelector('.app-switcher-overlay').click();
    expect(document.querySelector('.app-switcher-sheet')).toBeNull();

    button.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('.app-switcher-sheet')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('アイコン読み込み失敗で頭文字タイルに落ちる', () => {
    dispose = mountAppSwitcher(button, { currentPath: '/reader/' });
    button.click();
    const img = document.querySelector('.app-switcher-item img');
    img.dispatchEvent(new Event('error'));
    const fallback = document.querySelector('.app-switcher-fallback');
    expect(fallback).not.toBeNull();
    expect(fallback.textContent).toBe('智');
  });

  it('extraActions はシート下部に出て、押すと閉じてから呼ばれる', () => {
    const onAdmin = vi.fn();
    dispose = mountAppSwitcher(button, {
      currentPath: '/reader/',
      extraActions: [{ label: '管理', onClick: onAdmin }],
      extraActionsMobileOnly: true,
    });
    button.click();
    const actions = document.querySelector('.app-switcher-actions');
    expect(actions.classList.contains('mobile-only')).toBe(true);
    actions.querySelector('button').click();
    expect(onAdmin).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.app-switcher-sheet')).toBeNull();
  });

  it('dispose でボタンが無効になる', () => {
    dispose = mountAppSwitcher(button, { currentPath: '/reader/' });
    dispose();
    dispose = null;
    button.click();
    expect(document.querySelector('.app-switcher-sheet')).toBeNull();
  });
});

describe('applyAppOrder / appLinksFor order', () => {
  it('保存順が先に来て、順番に無いアプリは既定順で末尾に付く', () => {
    const links = appLinksFor({ order: ['whiteboard', 'reader', 'blog'] });
    expect(links.slice(0, 3).map((l) => l.name)).toEqual(['ホワイトボード', 'リーダー', 'ブログ']);
    expect(links).toHaveLength(17);
    expect(links[3].name).toBe('AI');
  });
  it('未知id・重複は無視し、未保存なら既定順', () => {
    expect(applyAppOrder(APP_LINKS, ['nope', 'tasks', 'tasks']).map(appIdOf).slice(0, 2)).toEqual(['tasks', 'ai']);
    expect(appLinksFor({ order: null }).map((l) => l.name)).toEqual(APP_LINKS.map((l) => l.name));
    expect(appLinksFor({ order: [] }).map((l) => l.name)).toEqual(APP_LINKS.map((l) => l.name));
  });
  it('シートは order 関数を読み、グリッドだけスクロールする', () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    const dispose = mountAppSwitcher(button, {
      currentPath: '/reader/',
      order: () => ['whiteboard'],
    });
    button.click();
    const items = [...document.querySelectorAll('.app-switcher-item')];
    expect(items[0].textContent).toContain('ホワイトボード');
    const style = document.getElementById('app-switcher-style').textContent;
    expect(style).toContain('.app-switcher-grid{');
    expect(style).toMatch(/\.app-switcher-grid\{[^}]*overflow-y:auto/);
    expect(style).toMatch(/\.app-switcher-actions\{flex:none/);
    // 最大3段: 1段 = アイコン52px + 間隔6px + 名前1行 (11.5px * 1.35)。
    // 段間18px×2と上下padding 2px×2を足し、小さい画面では88dvh上限を優先。
    expect(style).toContain('--app-switcher-row:calc(var(--app-switcher-icon) + 6px + 11.5px * 1.35)');
    expect(style).toMatch(/\.app-switcher-grid\{[^}]*max-height:min\(calc\(var\(--app-switcher-row\) \* 3 \+ var\(--app-switcher-row-gap\) \* 2 \+ 4px\),calc\(88dvh - 170px\)\)/);
    dispose();
  });
});
