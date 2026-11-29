// 記事本文 (要約・展開時の全文) に含まれる URL をリンクとして描画する
// ための分割ヘルパー。フィード由来のテキストを v-html で流し込むのは
// 注入の温床になるため、テキストと URL の断片に分け、描画側では
// テキストノードと <a :href> のバインディングだけで出す。

// URL 本体として認める文字は ASCII のみにする。本文が日本語のとき、
// URL の直後に空白なしで続く日本語 (「…をご覧ください」など) を
// URL の一部として飲み込まないためでもある。
const URL_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:\/?#[\]@!$&()*+,;=%]+/g;

// 文末に付いた句読点などは URL に含めない (「…はこちら https://…。」
// の「。」や、括弧書きの閉じ括弧など)。ASCII の閉じ括弧は、URL 内の
// 開き括弧と釣り合うものだけ残す (括弧入りの URL を壊さない)。
function splitTrailingPunct(url) {
  let rest = url;
  let trailing = '';
  for (;;) {
    const last = rest.slice(-1);
    if ('.,!?;:'.includes(last)) {
      trailing = last + trailing;
      rest = rest.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = rest.split('(').length - 1;
      const closes = rest.split(')').length - 1;
      if (closes > opens) {
        trailing = last + trailing;
        rest = rest.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return [rest, trailing];
}

// テキストを [{ text } | { url }] の断片配列に分ける。対象は http://
// または https:// で始まる URL のみ (「www.」だけの文字列はリンクに
// しない)。URL が無いテキストは [{ text }] になる。
export function splitLinkifiedText(text) {
  const src = typeof text === 'string' ? text : '';
  const parts = [];
  let last = 0;
  for (const m of src.matchAll(URL_PATTERN)) {
    const [url, trailing] = splitTrailingPunct(m[0]);
    // 句読点だけが残って URL の体を成さないものはリンクにしない。
    if (url === 'http://' || url === 'https://') continue;
    if (m.index > last) parts.push({ text: src.slice(last, m.index) });
    parts.push({ url });
    if (trailing) parts.push({ text: trailing });
    last = m.index + m[0].length;
  }
  if (last < src.length) parts.push({ text: src.slice(last) });
  return parts;
}
