import { nextTick, onUnmounted, ref, watch } from 'vue';
import { splitLinkifiedText } from './linkify.js';

// 測定の予約の共通形。状態変更の直後 (nextTick) に測るだけでは、
// ブラウザがレイアウトを確定させる前の値を読んで誤判定することが
// ある (起動直後や既読化の直後に、要約の「省略なし」と誤判定して
// ボタンが消えたままになる等)。次ティックで測ったうえで、
// レイアウトが落ち着く次のアニメーションフレームでもう一度
// 測り直して誤判定を正す。予約が重なっても、フレーム側の測定は
// 1回にまとめる。
function createDeferredMeasure(measure) {
  let framePending = false;
  return function scheduleMeasure() {
    nextTick(measure);
    if (framePending) return;
    framePending = true;
    const run = () => {
      framePending = false;
      measure();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else nextTick(run);
  };
}

export function useArticleSummaries(displayArticles, onExpand) {
  // 要約の「もっと見る」展開。折りたたみは CSS の line-clamp (3行) で、
  // 実際に省略されているカードにだけボタンを出すため、描画後に各要約
  // 要素の scrollHeight / clientHeight を比べて省略の有無を測る。
  // フィードが全文 (content) を持つ記事は、展開時に要約ではなく全文を
  // 出す。要約が3行に収まっていても全文が長ければ展開で増える分が
  // あるため、その場合は測定結果によらずボタンを出す。
  // 展開状態は記事ごとのローカル状態で、保存はしない。
  const expandedSummaryIds = ref(new Set());
  const clampedSummaryIds = ref(new Set());
  const summaryEls = new Map();

  function registerSummaryEl(id, el) {
    if (el) summaryEls.set(id, el);
    else summaryEls.delete(id);
  }

  function measureSummaries() {
    const next = new Set();
    for (const [id, el] of summaryEls) {
      if (expandedSummaryIds.value.has(id)) {
        // 展開中は測れない (省略されていない)。閉じたときに測り直すため、
        // それまでの省略判定は引き継ぐ。
        if (clampedSummaryIds.value.has(id)) next.add(id);
        continue;
      }
      if (el.scrollHeight === 0 && el.clientHeight === 0) {
        // まだレイアウトされていない (描画前・非表示) 要素は測れない。
        // 空振りの測定で判定を落とさないよう、前回を引き継ぐ。
        if (clampedSummaryIds.value.has(id)) next.add(id);
        continue;
      }
      if (el.scrollHeight > el.clientHeight + 1) next.add(id);
    }
    clampedSummaryIds.value = next;
  }

  const scheduleMeasureSummaries = createDeferredMeasure(measureSummaries);

  // 要約欄に出すテキスト。折りたたみ中は要約、展開中は全文 (あれば)。
  function summaryDisplayText(a) {
    if (expandedSummaryIds.value.has(a.id) && a.content) return a.content;
    return a.summary || '';
  }

  // 本文中の URL をリンクとして描画するための断片列 (linkify.js)。
  // v-html は使わず、テキストノードと <a :href> で描画する。
  function summaryParts(a) {
    return splitLinkifiedText(summaryDisplayText(a));
  }

  // 全文が要約より長い (＝展開すると表示が増える) 記事かどうか。
  function hasLongContent(a) {
    return !!(a.content && a.content.length > (a.summary || '').length);
  }

  function toggleSummary(id) {
    const next = new Set(expandedSummaryIds.value);
    if (next.has(id)) {
      next.delete(id);
      expandedSummaryIds.value = next;
      // 折りたたみ直後は再描画とレイアウトの確定を待って測り直す。
      scheduleMeasureSummaries();
    } else {
      next.add(id);
      expandedSummaryIds.value = next;
      onExpand(id);
    }
  }

  watch(displayArticles, () => scheduleMeasureSummaries());
  window.addEventListener('resize', scheduleMeasureSummaries);
  onUnmounted(() => window.removeEventListener('resize', scheduleMeasureSummaries));

  return {
    expandedSummaryIds, clampedSummaryIds, registerSummaryEl, scheduleMeasureSummaries,
    summaryParts, hasLongContent, toggleSummary,
  };
}

export function useFeedChipsLayout(chipFeeds) {
  // フィードチップ行の開閉 (PC幅のみ)。PC幅ではチップを折り返して
  // 全件見せるが、「すべて」では全フィードが縦に並んでファーストビューを
  // 占有するため、既定は CSS で2行までに抑え、はみ出すときだけ
  // 「すべて表示」で広げる。はみ出しの判定は要約と同じく、描画後の
  // scrollHeight / clientHeight の比較で行う (抑えたときにだけ差が出る。
  // スマホ幅では抑えないので差は出ず、トグルも出ない)。
  // 開閉状態は保存しない (画面を開いている間だけの状態)。
  const feedChipsExpanded = ref(false);
  const feedChipsOverflow = ref(false);
  let feedChipsEl = null;

  function registerFeedChipsEl(el) {
    feedChipsEl = el || null;
    if (el) scheduleMeasureFeedChips();
  }

  function measureFeedChips() {
    const el = feedChipsEl;
    if (!el) {
      feedChipsOverflow.value = false;
      return;
    }
    // 展開中は測れない (切れていない)。閉じたときに測り直すため、
    // それまでの省略判定は引き継ぐ。
    if (feedChipsExpanded.value) return;
    // まだレイアウトされていない (描画前・非表示) 要素は測れない。
    // 空振りの測定で判定を落とさないよう、前回を引き継ぐ。
    if (el.scrollHeight === 0 && el.clientHeight === 0) return;
    feedChipsOverflow.value = el.scrollHeight > el.clientHeight + 1;
  }

  // 測定の予約 (要約と同じ createDeferredMeasure の二段構え)。
  const scheduleMeasureFeedChips = createDeferredMeasure(measureFeedChips);

  function toggleFeedChips() {
    feedChipsExpanded.value = !feedChipsExpanded.value;
    // 閉じ直したら測り直す (対象が減って収まるようになった場合は
    // トグル自体を消す)。
    if (!feedChipsExpanded.value) scheduleMeasureFeedChips();
  }

  // チップの顔ぶれ (ID集合) が変わったら、閉じた状態に戻して測り直す。
  // 未読バッジの有無や並び順だけの変化では閉じず、測定だけ行う
  // (背景更新で一覧が差し替わっても、開いた状態は維持する)。
  let lastChipFeedIds = '';
  watch(chipFeeds, (feeds) => {
    const ids = feeds.map((f) => f.id).sort().join('\n');
    if (ids !== lastChipFeedIds) {
      lastChipFeedIds = ids;
      feedChipsExpanded.value = false;
    }
    scheduleMeasureFeedChips();
  });
  window.addEventListener('resize', scheduleMeasureFeedChips);
  onUnmounted(() => window.removeEventListener('resize', scheduleMeasureFeedChips));

  return {
    feedChipsExpanded, feedChipsOverflow, registerFeedChipsEl,
    toggleFeedChips, scheduleMeasureFeedChips,
  };
}
