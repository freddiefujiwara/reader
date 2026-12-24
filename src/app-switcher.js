// App switcher shared by the freddiefujiwara.com apps.
//
// This file is meant to stay byte-identical in every app (the same
// arrangement as staging-banner.js), so it is framework independent:
// plain DOM plus injected styles, no Vue. Each app only decides where
// the button goes and whether it is shown (owner login only; never
// for shared/readonly links or signed-out visitors).
//
// Links open in a new tab, like article links in reader, so music
// playback in the current tab keeps going.

// 既定の並びは利用頻度順 (2026-12-22 本人決定)。
// スクロールなしで見える3段 (12件) に毎日使うものを集め、
// 今開いているリーダーは最後。管理画面で並び替えれば端末・
// サーバー保存の順番が優先される。
export const APP_LINKS = [
  { name: 'AI', path: '/ai/', icon: 'icon-192.png', initial: '智' },
  // ホワイトボード。icon-192.png が無いため頭文字タイルに落ちる。
  // リンクは素の /whiteboard/ (マジックリンクは使わない)。
  { name: 'ホワイトボード', path: '/whiteboard/', icon: 'icon-192.png', initial: '板' },
  { name: 'タスク', path: '/tasks/', icon: 'icon-192.png', initial: '務' },
  { name: 'Gmail', path: '/gmail/', icon: 'icon-192.png', initial: '郵' },
  // トップ (/) はブログと被るため入れない (2026-12-17 本人決定)。
  { name: 'ブログ', path: '/blog/', icon: 'apple-touch-icon.png', initial: '文' },
  { name: '健康', path: '/health/', icon: 'icon-192.png', initial: '健' },
  { name: '資産', path: '/asset/', icon: 'icon-192.png', initial: '資' },
  { name: 'アラーム', path: '/alarm/', icon: 'icon-192.png', initial: '覚' },
  { name: '学习', path: '/xuexi/', icon: 'icon-192.png', initial: '学' },
  { name: 'SNS Analytics', path: '/social/', icon: 'icon-192.png', initial: '析' },
  { name: 'ツイート', path: '/tweet/', icon: 'icon-192.png', initial: '呟' },
  { name: '音楽管理', path: '/music-admin/', icon: 'icon-192.png', initial: '歌' },
  { name: '持ち物', path: '/everything-i-own-admin/', icon: 'icon-192.png', initial: '物' },
  // 在席確認 (presence)。icon-192.png が無いため頭文字タイルに落ちる。
  // マジックリンクはサーバーがオーナーにだけ overrides で配る。
  { name: '在席', path: '/presence/', icon: 'icon-192.png', initial: '席' },
  // ポートフォリオ構成図。ステージングと icon-192.png が無いため、
  // ステージングでも本番へ開き、アイコンは頭文字タイルに落ちる。
  { name: '構成図', path: '/portfolio-treemap/', icon: 'icon-192.png', initial: '構', noStaging: true },
  { name: 'バケットリスト', path: '/bucket-list-admin/', icon: 'icon-192.png', initial: '夢' },
  { name: 'リーダー', path: '/reader/', icon: 'icon-192.png', initial: '読' },
];

// Reader専用の外部アプリ。実URLは認証済みオーナー応答のみから渡し、
// 未設定・不正な値なら一覧に出さない（裸のドメインは404になる）。
const PRIVATE_APP_LINKS = [
  { name: 'ha.ze.gs', path: '/ha/', initial: '家', privateHost: 'ha.ze.gs' },
  { name: 'tv.ze.gs', path: '/tv/', initial: 'TV', privateHost: 'tv.ze.gs' },
];

function privateAppHref(app, overrides) {
  const value = overrides?.[appIdOf(app)];
  if (typeof value !== 'string') return '';
  const href = value.trim();
  const prefix = 'https://' + app.privateHost + '/';
  return href.startsWith(prefix) && /^[A-Za-z0-9_-]+$/.test(href.slice(prefix.length)) ? href : '';
}

function privateAppIcon(initial) {
  return 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 52 52"><rect width="52" height="52" rx="14" fill="#b23a1f"/><text x="26" y="32" text-anchor="middle" font-size="20" fill="white">' + initial + '</text></svg>'
  );
}

// アプリの識別子はパスのスラッシュを除いたもの (overrides のキーと同型)。
// 並び順の保存・同期ではこの id の配列を使う。
export function appIdOf(app) {
  return String(app?.path || '').replace(/^\/+|\/+$/g, '');
}

export const DEFAULT_APP_ORDER = [...APP_LINKS, ...PRIVATE_APP_LINKS].map(appIdOf);

// 保存された並び順 (id 配列) をリンク一覧へ適用する純関数。
// 未知 id・重複は無視し、順番に無いアプリ (新規追加分) は
// 既定順のまま末尾に付く。
export function applyAppOrder(links, order) {
  if (!Array.isArray(order) || !order.length) return links.slice();
  const byId = new Map(links.map((l) => [appIdOf(l), l]));
  const out = [];
  const seen = new Set();
  for (const id of order) {
    const link = byId.get(id);
    if (link && !seen.has(id)) { seen.add(id); out.push(link); }
  }
  for (const link of links) if (!seen.has(appIdOf(link))) out.push(link);
  return out;
}

export function shouldShowAppSwitcher(session) {
  return session?.role === 'owner';
}

export function isCurrentApp(pathname, appPath) {
  if (!pathname) return false;
  if (appPath === '/') return pathname === '/' || pathname === '/staging/';
  return pathname === appPath.slice(0, -1) || pathname.startsWith(appPath);
}

// overrides: サーバーがオーナーセッションにだけ配るリンク上書き
// ({ 'portfolio-treemap': 'https://...', presence: 'https://...' })。
// 状態埋め込み URL やマジックリンクなど
// 公開リポジトリへ入れないリンク用で、受け取った側はメモリ保持のみ。
// キーはパスのスラッシュを除いたもの。https の値だけを通す。
export function appLinksFor({ staging = false, currentPath = '', overrides = null, order = null } = {}) {
  const available = [...APP_LINKS, ...PRIVATE_APP_LINKS.filter((app) => privateAppHref(app, overrides))];
  return applyAppOrder(available, order).map((app) => {
    if (app.privateHost) {
      return { ...app, href: privateAppHref(app, overrides), iconHref: privateAppIcon(app.initial), current: false };
    }
    const key = app.path.replace(/^\/+|\/+$/g, '');
    const override = overrides && typeof overrides === 'object' ? overrides[key] : '';
    const href = typeof override === 'string' && /^https:\/\/[^\s]+$/.test(override.trim())
      ? override.trim()
      : staging && !app.noStaging
        ? (app.path === '/' ? '/staging/' : `${app.path}staging/`)
        : app.path;
    return {
      ...app,
      href,
      iconHref: `${staging && !app.noStaging ? (app.path === '/' ? '/staging/' : `${app.path}staging/`) : app.path}${app.icon}`,
      current: isCurrentApp(currentPath, app.path),
    };
  });
}

const STYLE_ID = 'app-switcher-style';

function ensureStyle(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.app-switcher-button{width:38px;height:38px;flex:none;display:grid;place-items:center;padding:0;border:1px solid var(--border,#e3ddd0);border-radius:11px;background:var(--surface,#fff);cursor:pointer}
.app-switcher-dots{display:grid;grid-template-columns:repeat(3,5px);gap:3px}
.app-switcher-dots i{width:5px;height:5px;border-radius:50%;background:var(--link,#b23a1f)}
.app-switcher-overlay{position:fixed;inset:0;z-index:200;background:rgba(34,29,22,.45);display:flex;align-items:flex-end;justify-content:center}
.app-switcher-sheet{width:100%;max-width:560px;max-height:88dvh;display:flex;flex-direction:column;overflow:hidden;background:var(--bg,#fbfaf7);color:var(--text,#221d16);border-radius:24px 24px 0 0;padding:10px 20px calc(18px + env(safe-area-inset-bottom,0px));box-shadow:var(--shadow,0 10px 30px rgba(64,42,20,.18));font-family:inherit}
.app-switcher-handle{flex:none;width:44px;height:5px;border-radius:999px;background:var(--border,#e3ddd0);margin:2px auto 14px}
.app-switcher-title{flex:none;font-family:"Shippori Mincho B1","Hiragino Mincho ProN","Yu Mincho",serif;font-size:20px;font-weight:700;line-height:1.3}
.app-switcher-note{flex:none;color:var(--muted,#5d5546);font-size:13px;margin:2px 0 16px}
/* グリッドは最大3段まで見せ、4段目以降はスクロール。
   1段 = アイコン52px + 間隔6px + 名前1行 (11.5px * 1.35)。
   小さい画面では従来の 88dvh 上限との小さい方を取る。 */
.app-switcher-grid{--app-switcher-icon:52px;--app-switcher-row-gap:18px;--app-switcher-row:calc(var(--app-switcher-icon) + 6px + 11.5px * 1.35);display:grid;grid-template-columns:repeat(4,1fr);gap:var(--app-switcher-row-gap) 8px;overflow-y:auto;min-height:0;max-height:min(calc(var(--app-switcher-row) * 3 + var(--app-switcher-row-gap) * 2 + 4px),calc(88dvh - 170px));overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:2px 0}
.app-switcher-item{display:flex;flex-direction:column;align-items:center;gap:6px;color:var(--text,#221d16);text-decoration:none;font-size:11.5px;line-height:1.35;text-align:center;word-break:break-word}
.app-switcher-icon{width:var(--app-switcher-icon,52px);height:var(--app-switcher-icon,52px);border-radius:14px;object-fit:cover;display:block;background:var(--surface-elevated,#f7e9e2)}
.app-switcher-fallback{display:flex;align-items:center;justify-content:center;background:var(--link,#b23a1f);color:var(--bg,#fbfaf7);font-family:"Shippori Mincho B1","Hiragino Mincho ProN","Yu Mincho",serif;font-size:24px;font-weight:700}
.app-switcher-item.is-current .app-switcher-icon{outline:2px solid var(--link,#b23a1f);outline-offset:2px}
.app-switcher-item.is-current{color:var(--link,#b23a1f);font-weight:700}
.app-switcher-actions{flex:none;display:flex;justify-content:center;gap:28px;margin-top:20px;padding-top:14px;border-top:1px solid var(--border,#e3ddd0)}
.app-switcher-action{background:none;border:0;color:var(--muted,#5d5546);font:inherit;font-size:13px;padding:6px 4px;cursor:pointer}
@media (min-width:721px){
  .app-switcher-overlay{align-items:flex-start;justify-content:flex-end;background:rgba(34,29,22,.28)}
  .app-switcher-sheet{width:380px;margin:72px 16px 0;border-radius:20px;padding:18px 20px}
  .app-switcher-handle{display:none}
  .app-switcher-actions.mobile-only{display:none}
}
@media (prefers-reduced-motion:no-preference){
  .app-switcher-sheet{animation:app-switcher-in .18s ease-out}
  @keyframes app-switcher-in{from{transform:translateY(12px);opacity:.6}to{transform:none;opacity:1}}
}`;
  doc.head.appendChild(style);
}

// Wires `buttonEl` as the 9-dot launcher. Options:
//   staging: link to the staging builds instead of production
//   currentPath: string, or a function returning the current pathname
//   extraActions: [{ label, onClick }] shown at the sheet bottom
//   extraActionsMobileOnly: hide extraActions on wide screens
//   overrides: link overrides object, or a function returning it
//   order: app id array (saved order), or a function returning it
// Returns a dispose function.
export function mountAppSwitcher(buttonEl, options = {}) {
  const doc = buttonEl.ownerDocument;
  ensureStyle(doc);
  buttonEl.classList.add('app-switcher-button');
  buttonEl.setAttribute('aria-label', 'アプリを切り替える');
  buttonEl.setAttribute('aria-haspopup', 'dialog');
  buttonEl.setAttribute('aria-expanded', 'false');
  if (!buttonEl.querySelector('.app-switcher-dots')) {
    const dots = doc.createElement('span');
    dots.className = 'app-switcher-dots';
    dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 9; i++) dots.appendChild(doc.createElement('i'));
    buttonEl.appendChild(dots);
  }

  let overlay = null;

  function close() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
    buttonEl.setAttribute('aria-expanded', 'false');
    doc.removeEventListener('keydown', onKeydown);
  }

  function onKeydown(event) {
    if (event.key === 'Escape') close();
  }

  function open() {
    if (overlay) return close();
    const currentPath = typeof options.currentPath === 'function'
      ? options.currentPath()
      : (options.currentPath ?? doc.location?.pathname ?? '');
    overlay = doc.createElement('div');
    overlay.className = 'app-switcher-overlay';
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close();
    });

    const sheet = doc.createElement('div');
    sheet.className = 'app-switcher-sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', 'アプリ');

    const handle = doc.createElement('div');
    handle.className = 'app-switcher-handle';
    sheet.appendChild(handle);

    const title = doc.createElement('div');
    title.className = 'app-switcher-title';
    title.textContent = 'アプリ';
    sheet.appendChild(title);

    const note = doc.createElement('p');
    note.className = 'app-switcher-note';
    note.textContent = '新しいタブで開きます（再生は続きます）';
    sheet.appendChild(note);

    const grid = doc.createElement('div');
    grid.className = 'app-switcher-grid';
    const overrides = typeof options.overrides === 'function' ? options.overrides() : options.overrides;
    const order = typeof options.order === 'function' ? options.order() : options.order;
    for (const app of appLinksFor({ staging: !!options.staging, currentPath, overrides, order })) {
      const a = doc.createElement('a');
      a.className = `app-switcher-item${app.current ? ' is-current' : ''}`;
      a.href = app.href;
      a.target = '_blank';
      a.rel = app.privateHost ? 'noopener noreferrer' : 'noopener';
      if (app.current) a.setAttribute('aria-current', 'page');
      const img = doc.createElement('img');
      img.className = 'app-switcher-icon';
      img.src = app.iconHref;
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => {
        const fallback = doc.createElement('span');
        fallback.className = 'app-switcher-icon app-switcher-fallback';
        fallback.textContent = app.initial;
        img.replaceWith(fallback);
      });
      a.appendChild(img);
      const label = doc.createElement('span');
      label.textContent = app.name;
      a.appendChild(label);
      a.addEventListener('click', (event) => {
        // The current app needs no new tab; just close the sheet.
        if (app.current) event.preventDefault();
        close();
      });
      grid.appendChild(a);
    }
    sheet.appendChild(grid);

    if (options.extraActions?.length) {
      const actions = doc.createElement('div');
      actions.className = `app-switcher-actions${options.extraActionsMobileOnly ? ' mobile-only' : ''}`;
      for (const action of options.extraActions) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'app-switcher-action';
        btn.textContent = action.label;
        btn.addEventListener('click', () => {
          close();
          action.onClick();
        });
        actions.appendChild(btn);
      }
      sheet.appendChild(actions);
    }

    overlay.appendChild(sheet);
    doc.body.appendChild(overlay);
    buttonEl.setAttribute('aria-expanded', 'true');
    doc.addEventListener('keydown', onKeydown);
  }

  buttonEl.addEventListener('click', open);
  return () => {
    close();
    buttonEl.removeEventListener('click', open);
  };
}
