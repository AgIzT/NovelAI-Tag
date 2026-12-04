import { escHtml } from './utils.js';
import { suggestCategory } from './compose-core.js';
import { LIMITS } from './constants.js';

const channels = {text:'PNG 文本块', exif:'EXIF', stealth:'隐写'};
const evidence = {画风:'画师串', 构图:'镜头词', 服装:'服装词', 动作:'动作词', 场景:'环境词', 人物:'人物或角色词'};

// 投稿、读图弹窗的样式按需插入。返回加载完成的 Promise（最多等 0.5 秒），打开弹窗前先等它，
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

export function sourceLabel(meta) {
  if (!meta) return '未读到参数 · 手动填写';
  const source = meta.model || meta.source || '原图';
  return [source, channels[meta.via]].filter(Boolean).join(' · ');
}

export function categoryReason(item, category) {
  const suggested = suggestCategory(item.prompt, item.characterPrompts);
  if (category !== suggested) return '当前已选「' + category + '」';
  return evidence[suggested] ? '根据' + evidence[suggested] + '推荐「' + suggested + '」' : '';
}

export function roleName(char, index) {
  return String(char.label || 'char' + (index + 1)).replace(/^char(\d+)$/i, '角色 $1');
}

export function characterEditor(characters, disabled = '') {
  if (!characters?.length) return '';
  const cards = characters.map((char, index) => {
    const label = escHtml(roleName(char, index));
    const hasNeg = Boolean(String(char.negative || '').trim());
    const openNeg = hasNeg && !String(char.prompt || '').trim();
    const promptField = '<textarea rows="3" class="compose-char-prompt sleek-scroll" aria-label="' + label +
      ' 正向" data-char-index="' + index + '" data-char-field="prompt" maxlength="' + LIMITS.prompt + '"' +
      disabled + '>' + escHtml(char.prompt) + '</textarea>';
    const negField = '<textarea rows="2" class="compose-char-neg sleek-scroll" aria-label="' + label +
      ' 负面" data-char-index="' + index + '" data-char-field="negative" maxlength="' + LIMITS.negative +
      '" placeholder="可选：' + label + ' 负面词"' + disabled + (openNeg ? '' : ' hidden') + '>' +
      escHtml(char.negative) + '</textarea>';
    const negLabel = hasNeg ? '负面 · 已填' : '＋ 负面';
    return '<section class="compose-char"><div class="compose-char-head"><b class="compose-char-label">' + label +
      '</b><button type="button" class="compose-char-neg-toggle" data-char-neg-toggle aria-expanded="' +
      String(openNeg) + '">' + negLabel + '</button></div>' + promptField + negField + '</section>';
  }).join('');
  return '<div class="compose-field-head"><b>角色提示词</b><span class="compose-signal">' + characters.length +
    ' 组角色</span></div><div class="compose-char-grid" data-count="' + characters.length + '">' + cards + '</div>';
}
