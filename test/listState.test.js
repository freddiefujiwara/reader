import { describe, it, expect } from 'vitest';
import {
  createListState,
  visibleArticles,
  patchArticle,
  patchFeedAttrs,
  shouldClearCategorySelection,
  withUnreadCounts,
  sortArticlesDesc,
  sortArticlesAsc,
  markAllReadInList,
  markAllReadScope,
  markAllReadTargets,
  mergePendingReadMarks,
  mergePendingStarMarks,
  isPlayableArticle,
  planArticleJump,
  visibleFeedChips,
  feedCategories,
  feedDisplayName,
} from '../src/lib/listState.js';

const A = (id, feedId, isRead = false) => ({ id, feedId, isRead });
const FEEDS = [
  { id: 'nhk', title: 'NHK', unreadCount: 2 },
  { id: 'zenn', title: 'Zenn', unreadCount: 1 },
];

function baseState() {
  return {
    ...createListState(),
    articles: [A('1', 'nhk'), A('2', 'nhk', true), A('3', 'zenn')],
    feeds: FEEDS.map((f) => ({ ...f })),
  };
}

describe('visibleArticles', () => {
  it('フィードで絞る', () => {
    const s = { ...baseState(), feedId: 'nhk' };
    expect(visibleArticles(s).map((a) => a.id)).toEqual(['1', '2']);
  });
  it('未読フィルタ', () => {
    const s = { ...baseState(), filter: 'unread' };
    expect(visibleArticles(s).map((a) => a.id)).toEqual(['1', '3']);
  });
  it('未読フィルタでも、保持集合に入れた既読は残す (Set でも配列でもよい)', () => {
    const s = { ...baseState(), filter: 'unread' };
    expect(visibleArticles(s, new Set(['2'])).map((a) => a.id)).toEqual(['1', '2', '3']);
    expect(visibleArticles(s, ['2']).map((a) => a.id)).toEqual(['1', '2', '3']);
    // 保持集合が無ければ従来どおり既読は出ない。
    expect(visibleArticles(s, new Set()).map((a) => a.id)).toEqual(['1', '3']);
  });
  it('保持集合はフィード・カテゴリの絞り込みを越えない', () => {
    const byFeed = { ...baseState(), filter: 'unread', feedId: 'zenn' };
    expect(visibleArticles(byFeed, new Set(['2'])).map((a) => a.id)).toEqual(['3']);
  });
  it('すべて表示では保持集合は影響しない', () => {
    const s = { ...baseState(), filter: 'all' };
    expect(visibleArticles(s, new Set(['2'])).map((a) => a.id)).toEqual(['1', '2', '3']);
  });
  it('並び順が asc のフィードの単体表示では古い順になる', () => {
    const dated = (id, feedId, publishedAt) => ({ id, feedId, isRead: false, publishedAt, fetchedAt: publishedAt });
    const s = {
      ...createListState(),
      feeds: [
        { id: 'cal', title: '予定', sortDirection: 'asc' },
        { id: 'nhk', title: 'NHK', sortDirection: 'desc' },
      ],
      articles: [
        dated('new', 'cal', '2026-11-25T00:00:00.000Z'),
        dated('old', 'cal', '2026-11-23T00:00:00.000Z'),
        dated('mid', 'cal', '2026-11-24T00:00:00.000Z'),
        dated('n1', 'nhk', '2026-11-25T00:00:00.000Z'),
      ],
      feedId: 'cal',
    };
    expect(visibleArticles(s).map((a) => a.id)).toEqual(['old', 'mid', 'new']);
    // desc のフィードは state の順 (新しい順) のまま。
    expect(visibleArticles({ ...s, feedId: 'nhk' }).map((a) => a.id)).toEqual(['n1']);
    // フィード単体でない表示 (全件) では asc の記事も並べ替えない。
    expect(visibleArticles({ ...s, feedId: '' }).map((a) => a.id)).toEqual(['new', 'old', 'mid', 'n1']);
  });
});

describe('patchArticle', () => {
  it('対象記事だけ差し替え、元配列を壊さない', () => {
    const s = baseState();
    const next = patchArticle(s.articles, '1', { isRead: true });
    expect(next[0].isRead).toBe(true);
    expect(s.articles[0].isRead).toBe(false);
    expect(next[1]).toBe(s.articles[1]);
  });
});

describe('withUnreadCounts', () => {
  it('ローカルの記事からフィード別未読数を付け直す', () => {
    const feeds = [{ id: 'nhk', unreadCount: 99 }, { id: 'zenn' }, { id: 'none' }];
    const articles = [A('1', 'nhk'), A('2', 'nhk', true), A('3', 'zenn'), A('4', 'zenn')];
    const next = withUnreadCounts(feeds, articles);
    expect(next.map((f) => f.unreadCount)).toEqual([1, 2, 0]);
    // 元のフィードは壊さない。
    expect(feeds[0].unreadCount).toBe(99);
  });
});

describe('sortArticlesDesc', () => {
  it('publishedAt の新しい順、無ければ fetchedAt で並べる', () => {
    const articles = [
      { id: 'a', publishedAt: '2026-11-10T00:00:00.000Z', fetchedAt: '2026-11-14T00:00:00.000Z' },
      { id: 'b', publishedAt: '2026-11-12T00:00:00.000Z', fetchedAt: '2026-11-13T00:00:00.000Z' },
      { id: 'c', publishedAt: '', fetchedAt: '2026-11-11T00:00:00.000Z' },
    ];
    expect(sortArticlesDesc(articles).map((x) => x.id)).toEqual(['b', 'c', 'a']);
    expect(articles.map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('sortArticlesAsc', () => {
  it('publishedAt の古い順、無ければ fetchedAt で並べる (desc の逆)', () => {
    const articles = [
      { id: 'a', publishedAt: '2026-11-10T00:00:00.000Z', fetchedAt: '2026-11-14T00:00:00.000Z' },
      { id: 'b', publishedAt: '2026-11-12T00:00:00.000Z', fetchedAt: '2026-11-13T00:00:00.000Z' },
      { id: 'c', publishedAt: '', fetchedAt: '2026-11-11T00:00:00.000Z' },
    ];
    expect(sortArticlesAsc(articles).map((x) => x.id)).toEqual(['a', 'c', 'b']);
    expect(articles.map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('patchFeedAttrs', () => {
  it('タイトルも差し替える', () => {
    const feeds = [
      { id: 'a', title: '旧い名前' },
      { id: 'b', title: 'そのまま' },
    ];
    const next = patchFeedAttrs(feeds, 'a', { title: '新しい名前' });
    expect(next[0].title).toBe('新しい名前');
    expect(next[1].title).toBe('そのまま');
    expect(feeds[0].title).toBe('旧い名前');
  });
  it('並び順は asc / desc に寄せて差し替える', () => {
    const feeds = [
      { id: 'a', sortDirection: 'desc' },
      { id: 'b', sortDirection: 'asc' },
    ];
    const next = patchFeedAttrs(feeds, 'a', { sortDirection: 'asc' });
    expect(next[0].sortDirection).toBe('asc');
    expect(next[1].sortDirection).toBe('asc');
    expect(feeds[0].sortDirection).toBe('desc');
    expect(patchFeedAttrs(feeds, 'b', { sortDirection: 'weird' })[1].sortDirection).toBe('desc');
  });
  it('削除同期は真偽値に寄せて差し替える', () => {
    const feeds = [
      { id: 'a', syncDeletes: false },
      { id: 'b', syncDeletes: true },
    ];
    const next = patchFeedAttrs(feeds, 'a', { syncDeletes: true });
    expect(next[0].syncDeletes).toBe(true);
    expect(next[1].syncDeletes).toBe(true);
    expect(feeds[0].syncDeletes).toBe(false);
    expect(patchFeedAttrs(feeds, 'b', { syncDeletes: 'on' })[1].syncDeletes).toBe(false);
  });
  it('スター選定は API の形 (文字列か null、整数か null) に寄せて差し替える', () => {
    const feeds = [
      { id: 'a', starMode: null, starCount: null, starMinSec: null },
      { id: 'b', starMode: 'all', starCount: null, starMinSec: null },
    ];
    const next = patchFeedAttrs(feeds, 'a', { starMode: 'recent', starCount: 5, starMinSec: 0 });
    expect(next[0]).toMatchObject({ starMode: 'recent', starCount: 5, starMinSec: 0 });
    expect(next[1].starMode).toBe('all');
    expect(feeds[0].starMode).toBe(null);
    // ペイロードの未指定 (モード ''・数値なし) は null に寄せる。
    const cleared = patchFeedAttrs(feeds, 'b', { starMode: '', starCount: undefined, starMinSec: undefined });
    expect(cleared[1]).toMatchObject({ starMode: null, starCount: null, starMinSec: null });
  });
  it('過去分ガードは API の形に寄せて差し替える', () => {
    const feeds = [
      { id: 'a', pastGuard: null },
      { id: 'b', pastGuard: 'read' },
    ];
    const next = patchFeedAttrs(feeds, 'a', { pastGuard: 'off' });
    expect(next[0].pastGuard).toBe('off');
    expect(next[1].pastGuard).toBe('read');
    expect(feeds[0].pastGuard).toBe(null);
    // ペイロードの未指定 (空文字) は null に寄せる。
    expect(patchFeedAttrs(feeds, 'b', { pastGuard: '' })[1].pastGuard).toBe(null);
    expect(patchFeedAttrs(feeds, 'b', { pastGuard: null })[1].pastGuard).toBe(null);
  });
  it('掃除の対象外は API の形に寄せて差し替える', () => {
    const feeds = [
      { id: 'a', pruneExempt: null },
      { id: 'b', pruneExempt: 'on' },
    ];
    const next = patchFeedAttrs(feeds, 'a', { pruneExempt: 'off' });
    expect(next[0].pruneExempt).toBe('off');
    expect(next[1].pruneExempt).toBe('on');
    expect(feeds[0].pruneExempt).toBe(null);
    // ペイロードの未指定 (空文字) は null に寄せる。
    expect(patchFeedAttrs(feeds, 'b', { pruneExempt: '' })[1].pruneExempt).toBe(null);
    expect(patchFeedAttrs(feeds, 'b', { pruneExempt: null })[1].pruneExempt).toBe(null);
  });
  it('fields に含まれるキーだけを差し替え、含まれない属性は保つ', () => {
    const feeds = [{ id: 'a', category: '個人', sortDirection: 'asc', pastGuard: 'off' }];
    const next = patchFeedAttrs(feeds, 'a', { category: '川口' });
    expect(next[0]).toMatchObject({ category: '川口', sortDirection: 'asc', pastGuard: 'off' });
  });
});

describe('markAllReadInList / markAllReadScope', () => {
  it('フィード指定ではそのフィードだけ既読化し未読数を 0 にする', () => {
    const next = markAllReadInList(baseState(), 'nhk');
    expect(next.articles.map((a) => a.isRead)).toEqual([true, true, false]);
    expect(next.feeds.find((f) => f.id === 'nhk').unreadCount).toBe(0);
    expect(next.feeds.find((f) => f.id === 'zenn').unreadCount).toBe(1);
  });
  it('フィード省略では全部を既読化する', () => {
    const next = markAllReadInList(baseState(), '');
    expect(next.articles.every((a) => a.isRead)).toBe(true);
    expect(next.feeds.every((f) => f.unreadCount === 0)).toBe(true);
  });
  it('scope はフィード指定がカテゴリより優先される', () => {
    const s = {
      ...createListState(),
      feeds: [
        { id: 'a', category: '楽天' },
        { id: 'b', category: '投資・FIRE' },
      ],
    };
    expect(markAllReadScope(s, 'b', '楽天')).toEqual({ b: true });
    expect(markAllReadScope(s, '', '楽天')).toEqual({ a: true });
    expect(markAllReadScope(s, '', '')).toEqual({ a: true, b: true });
  });
});

describe('markAllReadTargets', () => {
  it('全体では未読だけを返し、既読は含めない', () => {
    expect(markAllReadTargets(baseState(), '', '').map((a) => a.id)).toEqual(['1', '3']);
  });
  it('フィード指定ではそのフィードの未読だけを返す', () => {
    expect(markAllReadTargets(baseState(), 'nhk', '').map((a) => a.id)).toEqual(['1']);
    expect(markAllReadTargets(baseState(), 'zenn', '').map((a) => a.id)).toEqual(['3']);
  });
  it('カテゴリ指定ではカテゴリ内フィードの未読だけを返す', () => {
    const s = {
      ...createListState(),
      feeds: [
        { id: 'a', category: '楽天', unreadCount: 1 },
        { id: 'b', category: '投資・FIRE', unreadCount: 1 },
        { id: 'c', category: '楽天', unreadCount: 0 },
      ],
      articles: [A('1', 'a'), A('2', 'b'), A('3', 'c', true)],
    };
    expect(markAllReadTargets(s, '', '楽天').map((a) => a.id)).toEqual(['1']);
  });
  it('フィード指定がカテゴリより優先される', () => {
    const s = {
      ...createListState(),
      feeds: [
        { id: 'a', category: '楽天', unreadCount: 1 },
        { id: 'b', category: '投資・FIRE', unreadCount: 1 },
      ],
      articles: [A('1', 'a'), A('2', 'b')],
    };
    expect(markAllReadTargets(s, 'b', '楽天').map((a) => a.id)).toEqual(['2']);
  });
  it('articleFilter を渡すと条件に合う未読だけが対象になり未読数もその分だけ減る', () => {
    const s = baseState();
    s.articles = s.articles.map((a) => ({ ...a, audioUrl: a.id === '1' ? 'x' : '' }));
    const playable = (a) => !!a.audioUrl;
    expect(markAllReadTargets(s, '', '', playable).map((a) => a.id)).toEqual(['1']);
    const next = markAllReadInList(s, '', '', playable);
    expect(next.articles.map((a) => a.isRead)).toEqual([true, true, false]);
    expect(next.feeds.find((f) => f.id === 'nhk').unreadCount).toBe(1);
    expect(next.feeds.find((f) => f.id === 'zenn').unreadCount).toBe(1);
  });
  it('すべて既読なら空を返す', () => {
    const s = baseState();
    s.articles = s.articles.map((a) => ({ ...a, isRead: true }));
    expect(markAllReadTargets(s, '', '')).toEqual([]);
  });
});

describe('visibleFeedChips', () => {
  const feeds = [
    { id: 'a', unreadCount: 3 },
    { id: 'b', unreadCount: 0 },
    { id: 'c', unreadCount: 1 },
  ];
  it('すべてフィルタでは全フィード', () => {
    expect(visibleFeedChips({ feeds, filter: 'all', feedId: '' }).map((f) => f.id)).toEqual(['a', 'b', 'c']);
  });
  it('未読フィルタでは未読があるフィードだけ', () => {
    expect(visibleFeedChips({ feeds, filter: 'unread', feedId: '' }).map((f) => f.id)).toEqual(['a', 'c']);
  });
  it('未読が全くなければ空', () => {
    const zero = feeds.map((f) => ({ ...f, unreadCount: 0 }));
    expect(visibleFeedChips({ feeds: zero, filter: 'unread', feedId: '' })).toEqual([]);
  });
  it('選択中のフィードは未読ゼロでも残す', () => {
    expect(visibleFeedChips({ feeds, filter: 'unread', feedId: 'b' }).map((f) => f.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('feedCategories / カテゴリ絞り込み', () => {
  const feeds = [
    { id: 'a', category: '楽天', unreadCount: 2 },
    { id: 'b', category: '投資・FIRE', unreadCount: 0 },
    { id: 'c', category: '楽天', unreadCount: 0 },
    { id: 'd', category: '', unreadCount: 5 },
  ];
  it('カテゴリ名を出現順・重複なしで返す (空は除く)', () => {
    expect(feedCategories(feeds)).toEqual(['楽天', '投資・FIRE']);
  });
  it('チップはカテゴリで絞られ、未読ルールも重なる', () => {
    expect(visibleFeedChips({ feeds, filter: 'all', feedId: '', category: '楽天' }).map((f) => f.id)).toEqual(['a', 'c']);
    expect(visibleFeedChips({ feeds, filter: 'unread', feedId: '', category: '楽天' }).map((f) => f.id)).toEqual(['a']);
  });
  it('記事もカテゴリで絞る', () => {
    const state = {
      feeds, category: '楽天', feedId: '', filter: 'all',
      articles: [
        { id: '1', feedId: 'a', isRead: false },
        { id: '2', feedId: 'b', isRead: false },
      ],
    };
    expect(visibleArticles(state).map((x) => x.id)).toEqual(['1']);
  });
  it('フィード×未読の重なりで絞る', () => {
    const state = {
      feeds, category: '', feedId: 'a', filter: 'unread',
      articles: [
        { id: '1', feedId: 'a', isRead: false },
        { id: '2', feedId: 'a', isRead: true },
        { id: '3', feedId: 'b', isRead: false },
      ],
    };
    expect(visibleArticles(state).map((x) => x.id)).toEqual(['1']);
  });
  it('カテゴリ×フィードの重なり (選択フィードがカテゴリ外なら出ない)', () => {
    const mk = (category, feedId) => ({
      feeds, category, feedId, filter: 'all',
      articles: [
        { id: '1', feedId: 'a', isRead: false },
        { id: '2', feedId: 'b', isRead: false },
      ],
    });
    // b は「投資・FIRE」なので、カテゴリ「楽天」とフィード b の両立はしない。
    expect(visibleArticles(mk('楽天', 'b'))).toEqual([]);
    expect(visibleArticles(mk('投資・FIRE', 'b')).map((x) => x.id)).toEqual(['2']);
  });
  it('カテゴリ×未読の重なりで絞る', () => {
    const state = {
      feeds, category: '楽天', feedId: '', filter: 'unread',
      articles: [
        { id: '1', feedId: 'a', isRead: false },
        { id: '2', feedId: 'c', isRead: true },
        { id: '3', feedId: 'b', isRead: false },
      ],
    };
    expect(visibleArticles(state).map((x) => x.id)).toEqual(['1']);
  });
  it('markAllReadInList はカテゴリ範囲だけ既読化する', () => {
    const state = {
      feeds, category: '楽天', feedId: '', filter: 'unread',
      articles: [
        { id: '1', feedId: 'a', isRead: false },
        { id: '2', feedId: 'b', isRead: false },
      ],
    };
    const next = markAllReadInList(state, '', '楽天');
    expect(next.articles.map((x) => x.isRead)).toEqual([true, false]);
    expect(next.feeds.map((f) => f.unreadCount)).toEqual([0, 0, 0, 5]);
  });
});

describe('feedDisplayName', () => {
  it('タイトルがあればそれを出す (前後の空白は落とす)', () => {
    expect(feedDisplayName({ id: 'x', title: ' NHK ', url: 'https://example.com/rss' })).toBe('NHK');
  });
  it('タイトル未取得なら URL のホスト名で代替する', () => {
    expect(feedDisplayName({ id: 'x', title: '', url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCx' }))
      .toBe('www.youtube.com');
    expect(feedDisplayName({ id: 'x', title: '  ', url: 'https://anchor.fm/s/8c2088c/podcast/rss' }))
      .toBe('anchor.fm');
  });
  it('URL も解釈できなければ ID を出す', () => {
    expect(feedDisplayName({ id: 'abc123', title: '', url: 'not-a-url' })).toBe('abc123');
    expect(feedDisplayName(null)).toBe('');
  });
});

describe('shouldClearCategorySelection', () => {
  const feeds = [
    { id: 'a', category: 'ニュース' },
    { id: 'b', category: '技術' },
    { id: 'c', category: '' },
  ];
  it('選択中カテゴリを持つフィードがあれば維持する', () => {
    expect(shouldClearCategorySelection(feeds, 'ニュース')).toBe(false);
    expect(shouldClearCategorySelection(feeds, '技術')).toBe(false);
  });
  it('選択中カテゴリを持つフィードが1つも無ければ解除する', () => {
    expect(shouldClearCategorySelection(feeds, '川口')).toBe(true);
  });
  it('一覧が空 (読み込み中・未取得) の間は解除しない', () => {
    expect(shouldClearCategorySelection([], 'ニュース')).toBe(false);
    expect(shouldClearCategorySelection(null, 'ニュース')).toBe(false);
    expect(shouldClearCategorySelection(undefined, 'ニュース')).toBe(false);
  });
  it('選択が無い (空) ときは解除しない', () => {
    expect(shouldClearCategorySelection(feeds, '')).toBe(false);
    expect(shouldClearCategorySelection(feeds, null)).toBe(false);
  });
  it('カテゴリは前後の空白を除いて比べる', () => {
    expect(shouldClearCategorySelection([{ id: 'a', category: ' ニュース ' }], 'ニュース')).toBe(false);
    expect(shouldClearCategorySelection(feeds, ' ニュース ')).toBe(false);
  });
});

describe('patchFeedAttrs (カテゴリ)', () => {
  const FEEDS_WITH_CAT = [
    { id: 'a', title: 'A', category: 'ニュース' },
    { id: 'b', title: 'B', category: '技術' },
  ];

  it('対象フィードのカテゴリだけを差し替え、元の配列は壊さない', () => {
    const out = patchFeedAttrs(FEEDS_WITH_CAT, 'a', { category: '川口' });
    expect(out.map((f) => [f.id, f.category])).toEqual([
      ['a', '川口'],
      ['b', '技術'],
    ]);
    expect(FEEDS_WITH_CAT[0].category).toBe('ニュース');
    expect(out[1]).toBe(FEEDS_WITH_CAT[1]);
  });

  it('対象が無ければ中身は同じ (カテゴリは付けない)', () => {
    const out = patchFeedAttrs(FEEDS_WITH_CAT, 'missing', { category: '川口' });
    expect(out.map((f) => [f.id, f.category])).toEqual([
      ['a', 'ニュース'],
      ['b', '技術'],
    ]);
  });

  it('空カテゴリへの変更 (ジャンル解除) もそのまま反映する', () => {
    const out = patchFeedAttrs(FEEDS_WITH_CAT, 'b', { category: '' });
    expect(out[1].category).toBe('');
    expect(feedCategories(out)).toEqual(['ニュース']);
  });
});

describe('mergePendingReadMarks', () => {
  const views = () => [
    { id: 'a', isRead: false },
    { id: 'b', isRead: true },
    { id: 'c', isRead: false },
  ];

  it('控えが無ければ一覧はそのままで、keep は空', () => {
    const v = views();
    const out = mergePendingReadMarks(v, new Map());
    expect(out.articles).toBe(v);
    expect(out.keep.size).toBe(0);
  });

  it('スナップショットが古い (未読のまま) 記事は、控えの既読で上書きし、keep に残す', () => {
    const out = mergePendingReadMarks(views(), new Map([['a', true]]));
    expect(out.articles.map((x) => [x.id, x.isRead])).toEqual([
      ['a', true],
      ['b', true],
      ['c', false],
    ]);
    expect([...out.keep.entries()]).toEqual([['a', true]]);
  });

  it('スナップショット側が既に控えと一致していれば、控えから落とす (keep に残さない)', () => {
    const out = mergePendingReadMarks(views(), new Map([['b', true]]));
    expect(out.articles.map((x) => x.isRead)).toEqual([false, true, false]);
    expect(out.keep.size).toBe(0);
  });

  it('未読へ戻す変更も対称に扱う', () => {
    const out = mergePendingReadMarks(views(), new Map([['b', false]]));
    expect(out.articles.map((x) => [x.id, x.isRead])).toEqual([
      ['a', false],
      ['b', false],
      ['c', false],
    ]);
    expect([...out.keep.entries()]).toEqual([['b', false]]);
  });

  it('一覧から消えた記事への控えは落とす', () => {
    const out = mergePendingReadMarks(views(), new Map([['gone', true]]));
    expect(out.keep.size).toBe(0);
    expect(out.articles.map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('元の記事オブジェクトは壊さない', () => {
    const v = views();
    mergePendingReadMarks(v, new Map([['a', true]]));
    expect(v[0].isRead).toBe(false);
  });
});

describe('patchArticle のスター差し替え', () => {
  it('starred / starState だけを差し替え、他は壊さない', () => {
    const before = [{ id: 'a', isRead: false, starred: false, starState: '' }];
    const out = patchArticle(before, 'a', { starred: true, starState: 'on' });
    expect(out[0]).toEqual({ id: 'a', isRead: false, starred: true, starState: 'on' });
    expect(before[0].starred).toBe(false);
  });
});

describe('isPlayableArticle', () => {
  const yt = new Set(['yt-feed']);
  const withAudio = { audioUrl: 'https://example.com/a.m4a' };

  it('音声URLが無ければ、どのフィードでも対象外', () => {
    expect(isPlayableArticle({ feedId: 'pod', audioUrl: '' }, yt)).toBe(false);
    expect(isPlayableArticle({ feedId: 'yt-feed', audioUrl: '', starred: true }, yt)).toBe(false);
  });

  it('YouTube 以外のフィードは、音声URLがあればスター無しでも対象', () => {
    expect(isPlayableArticle({ ...withAudio, feedId: 'pod', starred: false }, yt)).toBe(true);
  });

  it('YouTube フィードは、スター付きのときだけ対象', () => {
    expect(isPlayableArticle({ ...withAudio, feedId: 'yt-feed', starred: true }, yt)).toBe(true);
    expect(isPlayableArticle({ ...withAudio, feedId: 'yt-feed', starred: false }, yt)).toBe(false);
    expect(isPlayableArticle({ ...withAudio, feedId: 'yt-feed' }, yt)).toBe(false);
  });
});

describe('mergePendingStarMarks', () => {
  const views = () => [
    { id: 'a', starred: false, starState: '' },
    { id: 'b', starred: true, starState: 'on' },
    { id: 'c', starred: true, starState: '' },
  ];

  it('控えが無ければ一覧はそのままで、keep は空', () => {
    const v = views();
    const out = mergePendingStarMarks(v, new Map());
    expect(out.articles).toBe(v);
    expect(out.keep.size).toBe(0);
  });

  it('スナップショットが古い記事は、控えのスターで上書きし、keep に残す', () => {
    const out = mergePendingStarMarks(views(), new Map([['a', { starred: true, starState: 'on' }]]));
    expect(out.articles[0]).toEqual({ id: 'a', starred: true, starState: 'on' });
    expect([...out.keep.keys()]).toEqual(['a']);
  });

  it('スナップショット側が既に控えと一致していれば、控えから落とす', () => {
    const out = mergePendingStarMarks(views(), new Map([['b', { starred: true, starState: 'on' }]]));
    expect(out.keep.size).toBe(0);
    expect(out.articles[1].starred).toBe(true);
  });

  it('外す変更も対称に扱う (starState の違いだけでも不一致とみなす)', () => {
    const out = mergePendingStarMarks(views(), new Map([['c', { starred: false, starState: 'off' }]]));
    expect(out.articles[2]).toEqual({ id: 'c', starred: false, starState: 'off' });
    expect([...out.keep.keys()]).toEqual(['c']);
  });

  it('一覧から消えた記事への控えは落とす', () => {
    const out = mergePendingStarMarks(views(), new Map([['gone', { starred: true, starState: 'on' }]]));
    expect(out.keep.size).toBe(0);
  });
});

describe('planArticleJump', () => {
  const feeds = [
    { id: 'f1', title: 'F1', category: '音楽' },
    { id: 'f2', title: 'F2', category: '教養・ラジオ' },
  ];
  const jumpState = () => ({
    ...createListState(),
    feeds: feeds.map((f) => ({ ...f })),
    articles: [A('a1', 'f1'), A('a2', 'f1', true), A('a3', 'f2'), A('a4', 'f1')],
  });

  it('記事が属するフィードとそのカテゴリを返す', () => {
    expect(planArticleJump(jumpState(), { id: 'a3', feedId: 'f2' }, 50))
      .toEqual({ category: '教養・ラジオ', feedId: 'f2', displayLimit: 50 });
  });

  it('カテゴリの無いフィードはカテゴリ無選択で返す', () => {
    expect(planArticleJump(baseState(), { id: '3', feedId: 'zenn' }, 50))
      .toEqual({ category: '', feedId: 'zenn', displayLimit: 50 });
  });

  it('現在の絞り込みや未読フィルタに左右されず、既読の記事も対象になる', () => {
    const s = { ...jumpState(), category: '教養・ラジオ', feedId: 'f2', filter: 'unread' };
    expect(planArticleJump(s, { id: 'a2', feedId: 'f1' }, 50))
      .toEqual({ category: '音楽', feedId: 'f1', displayLimit: 50 });
  });

  it('表示上限の外にある記事は、上限をその位置まで広げる', () => {
    // f1 の表示順は a1, a2, a4 で、a4 は 3 番目。
    expect(planArticleJump(jumpState(), { id: 'a4', feedId: 'f1' }, 2).displayLimit).toBe(3);
    // 上限の内側なら、渡された上限のまま。
    expect(planArticleJump(jumpState(), { id: 'a4', feedId: 'f1' }, 50).displayLimit).toBe(50);
  });

  it('フィードの並び順が古い順なら、その順序での位置で数える', () => {
    const s = jumpState();
    s.feeds[0].sortDirection = 'asc';
    s.articles = [
      { id: 'old', feedId: 'f1', isRead: false, publishedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'new', feedId: 'f1', isRead: false, publishedAt: '2026-02-01T00:00:00.000Z' },
    ];
    // 昇順では old が先頭で new は 2 番目。上限 1 では new が出ないため 2 へ広げる。
    expect(planArticleJump(s, { id: 'new', feedId: 'f1' }, 1).displayLimit).toBe(2);
    expect(planArticleJump(s, { id: 'old', feedId: 'f1' }, 1).displayLimit).toBe(1);
  });

  it('記事・フィードが無ければ null', () => {
    expect(planArticleJump(jumpState(), null, 50)).toBeNull();
    expect(planArticleJump(jumpState(), { id: 'a1', feedId: 'gone' }, 50)).toBeNull();
    expect(planArticleJump(jumpState(), { id: 'gone', feedId: 'f1' }, 50)).toBeNull();
  });
});
