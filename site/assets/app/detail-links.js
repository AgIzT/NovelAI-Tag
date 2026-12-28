/* 详情里的附属词条：「版本」一行换整条写法，部件条把服装、动作接回正向和角色词。
   谁跟着谁由 entry-links.js 算，怎么拼由 link-words.js 算；提示词框、复制和图片仍归 lightbox.js。

   link = { group, base, on, open }
   - base 是词用的那一版：看服装图时词不跟着换，仍是母条或刚看过的那一版；
   - on 是已经带上的部件，open 是展开看词的部件。 */
import { t as uiText, uiMsg } from './ui-language.js';
import { $, prefersReducedMotion } from './utils.js';
import { CARD_SPAN_MIN_ASPECT } from './media.js';
import { copyText, entryPromptText } from './copy.js';
import { animateUi } from './ui-motion.js';
import { entrySourceCodexId } from './original-capability.js';
import { entryGroup, isPart, memberTitle, namedEntry } from './entry-links.js';
import { cardBase, mergeParts, shortName, withParts } from './link-words.js';
import {
  bindPromptSelection, forgetPromptFold, refreshLightboxAccess, renderLightboxWords, renderPromptBlock, switchLightboxEntry,
} from './lightbox.js';

const LB_COMPACT_MEDIA = '(max-width:600px), (max-width:760px) and (orientation:portrait)';

const sameMembers = (a, b) => a.length === b.length && a.every((entry, i) => entry === b[i]);

const make = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const paint = (pre, text, part) => renderPromptBlock(pre, text, { highlighted: true, codexId: entrySourceCodexId(part) });

/** 打开或换到 entry 时的附属状态；同一组里换图时，带上的部件和正在用的那一版接着用。 */
export function detailLink(entry, previous = null) {
  const group = entryGroup(entry);
  const same = Boolean(group) && previous?.group.anchor === group.anchor;
  if (!same) holdPanel(false);
  if (!group) return null;
  const part = isPart(entry);
  const on = new Set(same ? group.parts.filter(item => previous.on.has(item)) : []);
  return {
    group: same && sameMembers(previous.group.members, group.members) ? previous.group : group,
    base: !part ? entry : same && group.versions.includes(previous.base) ? previous.base : cardBase(group, entry),
    on,
    open: new Set(part && !on.has(entry) ? [entry] : []),
  };
}

/** 带上部件后的正文、角色词和整条，copy(按钮) 复制整条；一块都没带时返回 null。
    characterPrompts[i].own 是词条自己的那段。 */
export function mergedWords({ group, base, on }) {
  const parts = group.parts.filter(part => on.has(part));
  if (!parts.length) return null;
  const merged = mergeParts(base, parts);
  const entry = withParts(base, parts);
  return {
    ...merged, entry,
    copy: anchor => {
      if (!refreshLightboxAccess()) return;
      const text = entryPromptText(entry);
      void copyText(text, uiMsg('已复制{0}：{1}', uiText('整套'), entry.title), anchor, {
        entry, sampleLabel: '已复制整套', fragment: { text, channel: 'positive', scope: 'merged-positive' },
      });
    },
    characterPrompts: merged.characterPrompts.map((item, i) => ({
      ...item, own: item.fresh ? item.prompt : base.characterPrompts[i].prompt,
    })),
  };
}

const faceName = (group, entry) => (entry === group.anchor ? uiText('主图') : shortName(entry));

/** 缩略条上写名字，横图占宽一点。 */
export function nameThumb(button, group, entry, aspect) {
  button.classList.add('is-named');
  button.classList.toggle('is-wide', aspect >= CARD_SPAN_MIN_ASPECT);
  button.append(make('span', '', faceName(group, entry)));
}

/** 电脑上信息栏按内容高度垂直居中，展开、接词会让整栏上下跳：先把上沿钉在原处，换词条时再松开。 */
export function holdPanel(hold) {
  const panel = $('#lightboxInfo');
  if (!panel) return;
  if (!hold || window.matchMedia?.(LB_COMPACT_MEDIA).matches) {
    panel.style.top = panel.style.marginBlock = panel.style.maxHeight = '';
    return;
  }
  const top = panel.offsetTop;
  panel.style.top = `${top}px`;
  panel.style.marginBlock = '0 auto';
  panel.style.maxHeight = `calc(100% - ${top + 18}px)`;
}

/** 同组里换图：图淡入，词也换了的话词一起淡入。 */
export function fadeSwitch(wordsChanged) {
  const fade = [{ opacity: 0.25 }, { opacity: 1 }];
  animateUi($('#lightboxImg'), fade, { duration: 220 });
  if (!wordsChanged) return;
  for (const id of ['#lightboxTags', '#characterPromptsBlock']) animateUi($(id), fade, { duration: 260 });
}

/* ---------- 接进来的词 ---------- */

/* 排在原来的词后面，单独一块、写明来自哪条；始终整段显示，不跟着上面的框折起 */
function paintAdded(merged) {
  for (const block of document.querySelectorAll('#lightboxInfo .lb-added')) {
    block.querySelectorAll('pre').forEach(forgetPromptFold);
    block.remove();
  }
  if (!merged) return;
  const add = (parent, part, text, before = null) => {
    const block = make('div', 'lb-added');
    block.dataset.part = part.id;
    const pre = make('pre');
    block.append(make('span', 'lb-added-from', part.title), pre);
    parent.insertBefore(block, before);
    paint(pre, text, part);
  };
  for (const part of merged.tagsFrom) add($('#lightboxTags').parentElement, part, String(part.tags).trim());
  const boxes = document.querySelectorAll('#lightboxCharacterPrompts .character-prompt');
  merged.characterPrompts.forEach((item, i) => {
    const box = boxes[i];
    for (const { part, text } of item.added) add(box, part, text, box.querySelector('.character-prompt-negative'));
    if (!item.fresh) return;
    box.classList.add('lb-fresh');
    box.dataset.part = item.fresh.id;
    box.querySelector('.section-label')?.append(make('span', 'lb-added-from', item.fresh.title));
  });
}

const addedBlocks = part => document.querySelectorAll(`#lightboxInfo [data-part="${CSS.escape(part.id)}"]`);

/* 接到了哪几处：「已接进正向、char2」。同名角色分不清时说第几个 */
function whereText(part, merged) {
  const labels = merged.characterPrompts.map(item => item.label);
  const places = merged.tagsFrom.includes(part) ? [uiText('正向')] : [];
  merged.characterPrompts.forEach((item, i) => {
    if (item.fresh !== part && !item.added.some(added => added.part === part)) return;
    places.push(labels.indexOf(item.label) === labels.lastIndexOf(item.label) ? item.label : uiMsg('第 {0} 个角色', i + 1));
  });
  const text = places.join('、');
  return uiMsg('已接进{0}', (/^[a-z]/i.test(text) ? ' ' : '') + text);
}

/* ---------- 版本行和部件条 ---------- */

let shown = null;   // 已画好的那一组：{ group, host, versions, bars }

/** link 为空时整块收走；merged 是 mergedWords 的结果。 */
export function renderDetailLinks(link, merged = null) {
  if (shown && (shown.group !== link?.group || !shown.host.isConnected)) {
    shown.host.querySelectorAll('pre').forEach(forgetPromptFold);
    shown.host.remove();
    shown = null;
  }
  paintAdded(merged);
  if (!link) {
    holdPanel(false);
    return;
  }
  if (!shown) {
    const host = make('div', 'lb-links');
    host.id = 'lightboxLinks';
    shown = { group: link.group, host, versions: new Map(), bars: new Map() };
    if (link.group.versions.length > 1) host.append(buildVersions(link.group));
    $('.lightbox-head').after(host);
    for (const part of link.group.parts) {
      const bar = buildBar(part);
      shown.bars.set(part, bar);
      host.append(bar.root);
      paintPart(bar.full, part);
    }
  }
  for (const [entry, button] of shown.versions) button.setAttribute('aria-pressed', String(entry === link.base));
  for (const [part, bar] of shown.bars) syncBar(bar, part, link, merged);
}

function buildVersions(group) {
  const row = make('div', 'lb-versions');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', uiText('版本'));
  row.append(make('span', 'section-label', uiText('版本')));
  for (const entry of group.versions) {
    const button = make('button', 'lb-version ui-press', faceName(group, entry));
    button.type = 'button';
    button.title = entry.title;
    button.onclick = event => {
      event.stopPropagation();
      switchLightboxEntry(entry, { anchor: () => $('#lightboxLinks') });
    };
    shown.versions.set(entry, button);
    row.append(button);
  }
  return row;
}

function buildBar(part) {
  const root = make('section', 'lb-part lightbox-section');
  root.setAttribute('aria-label', part.title);
  const row = make('div', 'lb-part-row');
  const main = make('button', 'lb-part-main');
  main.type = 'button';
  const line = make('span', 'lb-part-line');
  main.append(make('b', '', part.title), line);
  const copy = make('button', 'lb-part-copy ui-press');
  copy.type = 'button';
  const label = make('label', 'lb-part-switch');
  const track = make('span', 'switch live');
  const input = make('input');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', uiMsg('带上{0}', part.title));
  track.append(input, make('i'));
  label.append(make('span', '', uiText('带上')), track);
  row.append(main, copy, label);
  const fold = make('div', 'lb-part-fold');
  const full = make('div', 'lb-part-full');
  fold.append(full);
  root.append(row, fold);
  return { root, main, line, copy, input, full };
}

/* 展开后逐段列出部件自己的词，每段都能选 tag */
function paintPart(full, part) {
  const add = (label, text, where) => {
    if (!String(text || '').trim()) return;
    const head = make('div', 'section-head');
    head.append(make('div', 'section-label', label));
    const pre = make('pre');
    full.append(head, pre);
    paint(pre, text, part);
    bindPromptSelection(pre, text, { entry: namedEntry(part), ...where });
  };
  add(uiText('正向'), part.tags, { channel: 'positive' });
  (part.characterPrompts || []).forEach((item, i) => {
    add(item.label, item.prompt, { channel: 'character-positive', characterIndex: i, label: item.label });
  });
}

function syncBar(bar, part, link, merged) {
  const { root, main, line, copy, input, full } = bar;
  const on = link.on.has(part), open = !on && link.open.has(part);
  root.classList.toggle('is-on', on);
  root.classList.toggle('is-open', open);
  full.inert = !open;
  input.checked = on;
  main.setAttribute('aria-expanded', String(open));
  // sdMode 只为去掉「char1:」这类标记，这里是一行预览
  line.textContent = on ? whereText(part, merged) : entryPromptText(part, { sdMode: true }).replace(/\s*\n+\s*/g, ' ');
  copy.textContent = uiText(on ? '复制整套' : '复制');
  copy.title = on ? uiText('复制整套') : uiMsg('复制 {0}', part.title);
  copy.onclick = event => {
    event.stopPropagation();
    if (on) merged.copy(copy);
    else copyPart(part, copy);
  };
  input.onchange = () => {
    holdPanel(true);
    link.on[input.checked ? 'add' : 'delete'](part);
    link.open.delete(part);
    renderLightboxWords();
    if (!link.on.has(part)) return;
    for (const block of addedBlocks(part)) {
      animateUi(block, [{ opacity: 0, translate: '0 -6px' }, { opacity: 1, translate: '0 0' }], { duration: 420 });
    }
  };
  main.onclick = event => {
    event.stopPropagation();
    if (on) {
      // 已经接进去了：带到接好的那段词前
      const still = prefersReducedMotion() || document.documentElement.classList.contains('motion-off');
      addedBlocks(part)[0]?.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
      return;
    }
    holdPanel(true);
    link.open[open ? 'delete' : 'add'](part);
    syncBar(bar, part, link, merged);
  };
}

function copyPart(part, anchor) {
  if (!refreshLightboxAccess(part)) return;
  const text = entryPromptText(part);
  void copyText(text, `${uiText('已复制')}：${memberTitle(part)}`, anchor, {
    entry: namedEntry(part), fragment: { text, channel: 'positive', scope: 'merged-positive' },
  });
}
