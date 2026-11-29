import { describe, it, expect } from 'vitest';
import { splitLinkifiedText } from '../src/lib/linkify.js';

describe('splitLinkifiedText', () => {
  it('URL が無いテキストはそのまま1断片', () => {
    expect(splitLinkifiedText('ただの文章です。リンクはありません。')).toEqual([
      { text: 'ただの文章です。リンクはありません。' },
    ]);
  });

  it('空文字や文字列以外は空配列 / テキスト断片にならない', () => {
    expect(splitLinkifiedText('')).toEqual([]);
    expect(splitLinkifiedText(null)).toEqual([]);
    expect(splitLinkifiedText(undefined)).toEqual([]);
  });

  it('文頭の URL', () => {
    expect(splitLinkifiedText('https://example.com から始まる文')).toEqual([
      { url: 'https://example.com' },
      { text: ' から始まる文' },
    ]);
  });

  it('文中の URL', () => {
    expect(splitLinkifiedText('詳しくは https://example.com/path を見てください')).toEqual([
      { text: '詳しくは ' },
      { url: 'https://example.com/path' },
      { text: ' を見てください' },
    ]);
  });

  it('文末の URL', () => {
    expect(splitLinkifiedText('リンクは https://example.com/end')).toEqual([
      { text: 'リンクは ' },
      { url: 'https://example.com/end' },
    ]);
  });

  it('複数の URL', () => {
    expect(splitLinkifiedText('https://a.example.com と https://b.example.com/path の2つ')).toEqual([
      { url: 'https://a.example.com' },
      { text: ' と ' },
      { url: 'https://b.example.com/path' },
      { text: ' の2つ' },
    ]);
  });

  it('クエリ文字列つき URL はまるごとリンクになる', () => {
    expect(splitLinkifiedText('検索: https://example.com/search?q=reader&page=2 です')).toEqual([
      { text: '検索: ' },
      { url: 'https://example.com/search?q=reader&page=2' },
      { text: ' です' },
    ]);
  });

  it('http:// の URL も対象', () => {
    expect(splitLinkifiedText('旧サイト http://example.com/ へ')).toEqual([
      { text: '旧サイト ' },
      { url: 'http://example.com/' },
      { text: ' へ' },
    ]);
  });

  it('末尾の日本語句読点は URL に含めない', () => {
    expect(splitLinkifiedText('こちら https://example.com/foo。次です')).toEqual([
      { text: 'こちら ' },
      { url: 'https://example.com/foo' },
      { text: '。次です' },
    ]);
    expect(splitLinkifiedText('こちら https://example.com/foo、次です')).toEqual([
      { text: 'こちら ' },
      { url: 'https://example.com/foo' },
      { text: '、次です' },
    ]);
  });

  it('URL の直後に空白なしで続く日本語を飲み込まない', () => {
    expect(splitLinkifiedText('詳細はhttps://example.com/pathをご覧ください')).toEqual([
      { text: '詳細は' },
      { url: 'https://example.com/path' },
      { text: 'をご覧ください' },
    ]);
  });

  it('括弧書きの閉じ括弧は URL に含めない', () => {
    expect(splitLinkifiedText('（https://example.com/foo）')).toEqual([
      { text: '（' },
      { url: 'https://example.com/foo' },
      { text: '）' },
    ]);
    expect(splitLinkifiedText('(https://example.com/foo) を参照')).toEqual([
      { text: '(' },
      { url: 'https://example.com/foo' },
      { text: ')' },
      { text: ' を参照' },
    ]);
  });

  it('URL 内の釣り合った括弧は残す', () => {
    expect(splitLinkifiedText('https://en.wikipedia.org/wiki/Foo_(bar) の記事')).toEqual([
      { url: 'https://en.wikipedia.org/wiki/Foo_(bar)' },
      { text: ' の記事' },
    ]);
  });

  it('文末のピリオドは URL に含めない', () => {
    expect(splitLinkifiedText('See https://example.com/foo.')).toEqual([
      { text: 'See ' },
      { url: 'https://example.com/foo' },
      { text: '.' },
    ]);
  });

  it('www. だけの文字列はリンクにしない', () => {
    expect(splitLinkifiedText('www.example.com へアクセス')).toEqual([
      { text: 'www.example.com へアクセス' },
    ]);
  });

  it('改行を挟んだ URL もそれぞれリンクになる', () => {
    expect(splitLinkifiedText('1行目 https://example.com/a\n2行目 https://example.com/b')).toEqual([
      { text: '1行目 ' },
      { url: 'https://example.com/a' },
      { text: '\n2行目 ' },
      { url: 'https://example.com/b' },
    ]);
  });
});
