/* 先锁定本次浏览的语言。查词只在界面输出处发生，不改变任何法典字段。
   index.html 的 uiLocale 与已有脚本和数据并行，中文界面不请求韩语词表。缓存错开时的短缓冲见 startup.js。 */
let base;
export const isKorean = () => Boolean(base);
export const uiLocale = () => base ? 'ko-KR' : 'zh-CN';
export const t = (text, sense) => base?.[sense ? sense + '|' + text : text] || text;
export const uiCount = (text, count) => t(text).replace('{count}', count);

// 动态句只插入显示值，顺序可变。用户内容永远不参与查词或二次替换。
export function uiMsg(key, ...values) {
  return fillUi(t(key), ...values);
}
export function fillUi(text, ...values) {
  return text.replace(/\{(\d+)\}/g, (_, index) => String(values[index]));
}

// 译文缺失提醒不占用普通消息的撤销按钮，不抢表单焦点。
export function languageNotice() {
  const note = document.getElementById('uiFallback');
  note.hidden = false;
  note.textContent = t('部分界面暂用中文') + ' ×';
  note.onclick = () => { note.hidden = true; };
}
// 编辑器挂载后才登记检查。切换语言不会为了检查草稿下载投稿或中转站模块。
export const uiReloadChecks = {};
const applied = new Set();
export const hasUiGroup = group => applied.has(group);
let decided = false, pendingStartup, finishStartup;
export function loadUiGroup(group) {
  if (!group || applied.has(group)) return;
  // 直达绘集和记忆停靠会提早请求。只让这些面板等语言决定，书目和首图无需等它们。
  const ui = globalThis.__atlasUi;
  if (!base && (decided || !ui?.requested)) return;
  const ready = !decided && (pendingStartup ??= new Promise(resolve => { finishStartup = resolve; }));
  return ui.load(group).then(async words => {
    if (ready) await ready;
    if (!base) return;
    if (!words || applied.has(group)) {
      if (!words) languageNotice();
      return;
    }
    applied.add(group);
    Object.assign(base, words);
    labelUi(document, '[data-l10n="' + group + '"]', base);
  });
}

// 只看模板里标记过的直接文本和固定属性。混排时保留图标、子节点和所有表单值。
export function labelUi(root, marker, dictionary) {
  if (!dictionary || !root) return;
  for (const el of root.querySelectorAll(marker)) {
    for (const name of ['aria-label', 'placeholder', 'title', 'alt']) {
      const value = el.getAttribute(name);
      if (value && dictionary[value]) el.setAttribute(name, dictionary[value]);
    }
    for (const child of el.childNodes) {
      if (child.nodeType !== 3) continue;
      const key = child.data.trim();
      if (key && dictionary[key]) child.data = child.data.replace(key, () => dictionary[key]);
    }
  }
}

const labelled = new WeakSet();
export function openUiSection(el) {
  if (!base || !el || labelled.has(el)) return;
  const apply = () => {
    labelUi(el, '[data-ui-open]', base);
    labelled.add(el);
  };
  if (/^(settings|historyPanel|shortcutHelp|recentClearConfirm|about|groupPanel|codexArchive)$/.test(el.id)) {
    const wait = loadUiGroup('help');
    if (wait) {
      wait.then(() => { if (applied.has('help')) apply(); });
      return;
    }
  }
  apply();
}

// 高亮保存的偏好。跟随浏览器时不把自动识别的结果写成手动选择。
export function markUiMode(box, mode) {
  for (const item of box.querySelectorAll('[data-lang]')) item.setAttribute('aria-pressed', item.dataset.lang === mode);
}

export function activateUi() {
  const ui = globalThis.__atlasUi;
  if (decided || !ui) return;
  decided = true;
  base = ui.base;
  finishStartup?.();
  const box = document.getElementById('languageBox');
  markUiMode(box, ui.mode);
  const status = box.querySelector('#languageStatus');
  const announce = text => {
    status.hidden = false;
    status.textContent = text;
  };
  if (base) {
    if (document.title === '法典图鉴 · NovelAI 提示词') document.title = t(document.title);
    labelUi(document, '[data-ui]', base);
    labelUi(document.getElementById('cardTpl')?.content, '[data-ui]', base);
  } else if (ui.requested) {
    document.documentElement.lang = 'zh-CN';
    status.lang = 'ko';
    announce('한국어를 다시 선택해 주세요.');
  }
  box.onclick = event => {
    const lang = event.target.closest('[data-lang]')?.dataset.lang;
    if (!lang) return;
    const korean = ui.wantsKorean(lang);
    const words = korean && !base && ui.load('base');
    import('./ui-language-choice.js').then(mod => mod.chooseUi(lang, korean, box, words)).catch(() => announce('请重试 / 다시 시도해 주세요'));
  };
}
