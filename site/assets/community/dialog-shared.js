// 两个弹窗共用同一份历史记录。旧标签页可能已加载不导出这个键的 owner-records.js。
export const COMMUNITY_SUBMISSIONS_KEY = 'fadian-community-submissions-v1';

// 投稿、我的投稿和读图弹窗的样式按需插入。返回加载完成的 Promise（最多等 0.5 秒），打开弹窗前先等它，
// 否则第一次打开时弹窗比样式先出来，网速慢会闪一下没排版的表单。
let dialogStylesPromise = null;
export function loadDialogStyles() {
  if (dialogStylesPromise) return dialogStylesPromise;
  if (document.getElementById('communityDialogStyles')) return (dialogStylesPromise = Promise.resolve());
  const css = document.createElement('link');
  css.id = 'communityDialogStyles';
  css.rel = 'stylesheet';
  css.href = new URL('../community-composer.css', import.meta.url).href;
  dialogStylesPromise = new Promise(resolve => {
    const timer = setTimeout(resolve, 500);
    const done = () => { clearTimeout(timer); resolve(); };
    css.addEventListener?.('load', done, { once: true });
    css.addEventListener?.('error', done, { once: true });
  });
  document.head.appendChild(css);
  return dialogStylesPromise;
}
