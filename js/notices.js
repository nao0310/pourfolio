// ホームのお知らせのまとまり（D-190）：1件1行を1枚のカードに並べ、出す物が1つもなければカードごと隠す。
// 中の1件ずつを出す・閉じるのは、今までどおり js/dismiss-card.js（×）と各画面のスクリプト。
// 閉じたときの短い知らせ（.dismiss-note）が出ている間は、カードを残す。

/** @param {HTMLElement} box お知らせのカード（中に .notice が並ぶ） */
export function watchNotices(box) {
  const sync = () => {
    const show = [...box.children].some((c) => (c.classList.contains('notice') || c.classList.contains('dismiss-note')) && !c.hidden);
    if (box.hidden === show) box.hidden = !show;
  };
  new MutationObserver(sync).observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  sync();
}
