import { t as uiText, uiMsg } from './ui-language.js';
import { normalizeRelayEntry, planItemPrompt } from './tag-relay-core.js';
import { analyzeOutput, foldRanges, outputOf, scrub, tokens, wrapWeighted } from './tag-relay-text.js';

const ZW = '\u200b';
const OFF_OPEN = `${ZW}~`, OFF_CLOSE = `~${ZW}`;
const SOURCE_MIME = 'application/x-relay-source';
const PIC_DRAG_MIME = 'application/x-relay-pic-index';
const SEP = /[,，\r\n]/;
const SYM_RE = /(^~|~$|::|(?<=^|::|\{|\[|\()#|#(?=.))/g;
const SVG_NS = 'http://www.w3.org/2000/svg';
const element = (tag, className, text) => {
  const node = document.createElement(tag);
  node.className = className;
  if (tag === 'button' || tag === 'a') node.classList.add('ui-press');
  if (text !== undefined) node.textContent = text;
  return node;
};
const formatMult = value => Number(Number(value).toFixed(2)).toString();
const eyeSvg = off => {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const paths = off
    ? ['M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a21.77 21.77 0 0 1 5.06-5.94',
      'M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19', 'M1 1 23 23']
    : ['M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z', 'M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6z'];
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
};
/* 将 # / :: / ~ 拆进只降透明度的 span，不改任何盒模型与字宽，保持镜像逐字符对齐。 */
const appendTokenText = (parent, rawText) => {
  if (!/[#:~]/.test(rawText)) { parent.append(rawText); return; }
  SYM_RE.lastIndex = 0;
  let last = 0, match;
  while ((match = SYM_RE.exec(rawText)) !== null) {
    if (match.index > last) parent.append(rawText.slice(last, match.index));
    parent.append(element('span', 'relay-sym', match[0]));
    last = match.index + match[0].length;
  }
  if (last < rawText.length) parent.append(rawText.slice(last));
};

/* 会话只存文本和旁路表。未引用的折叠记录暂不回收：浏览器撤销仍可能恢复它。 */
export function createRelayEditor({ root, onChange = () => {}, isLocked = () => false, translate = () => '', onSourceDrop,
  notify = () => {}, requestName = async () => uiText('词组'), deferInitial = false }) {
  const session = { channel: 'positive', dedupe: true,
    positive: { text: '', folds: new Map() }, negative: { text: '', folds: new Map() } };
  const views = new Map();
  const panel = element('div', 'relay-token-panel');
  const actions = element('div', 'relay-editor-actions');
  actions.append(panel);
  /* 通道切换用站内共用的 .seg-tabs（ui-kit.css），别再造第五套。
     列数与选中位置走 JS 写的 --seg-count / --seg-index，与公告、屏蔽清单、反馈三处同源。 */
  const channels = element('div', 'seg-tabs relay-editor-channels');
  channels.setAttribute('role', 'tablist');
  channels.setAttribute('aria-label', uiText('提示词通道'));
  channels.style.setProperty('--seg-count', '2');
  const buttons = new Map(), channelBadges = new Map();
  const phoneQuery = window.matchMedia('(max-width:600px)');
  const editorBar = element('div', 'relay-editor-bar');
  const picsToggle = element('button', 'relay-pics-toggle', uiText('例图 0'));
  picsToggle.type = 'button';
  picsToggle.setAttribute('aria-controls', 'relayEditorPics');
  picsToggle.setAttribute('aria-expanded', 'false');
  picsToggle.hidden = true;
  editorBar.append(channels, picsToggle);
  /* 例图条：当前通道里带图的词组，按正文顺序一组一张。它不在文字流里，所以能占位，
     镜像那条「只画不占位」的约束管不到这里。外包一层承接左右边缘渐隐提示。 */
  const picsWrap = element('div', 'relay-pics-wrap');
  picsWrap.hidden = true;
  const pics = element('div', 'relay-pics');
  pics.id = 'relayEditorPics';
  pics.setAttribute('role', 'group');
  pics.setAttribute('aria-label', uiText('词组例图'));
  pics.hidden = true;
  picsWrap.append(pics);
  let picsCount = 0, picsExpanded = false, dragPicIndex = -1;
  let panelActive = false, panelSignature = '', picsSignature = '', panelHost = panel;
  let editingWeightStart = -1, commitPendingWeight = null;
  let editVersion = 0;
  const expansions = new Map();
  root.classList.add('relay-editor');
  root.replaceChildren(editorBar, picsWrap, actions);
  const here = () => session[session.channel];
  const view = () => views.get(session.channel);
  const button = (label, action, host = panelHost) => {
    const node = element('button', '', label);
    node.type = 'button';
    node.addEventListener('mousedown', event => event.preventDefault());
    node.addEventListener('click', action);
    host.append(node);
    return node;
  };
  for (const [channel, label] of [['positive', uiText('正向')], ['negative', uiText('负面')]]) {
    const channelButton = element('button', '');
    channelButton.type = 'button';
    channelButton.setAttribute('role', 'tab');
    channelButton.id = `relayEditorTab-${channel}`;
    channelButton.setAttribute('aria-selected', 'false');
    channelButton.setAttribute('aria-controls', `relayEditorSurface-${channel}`);
    const badge = element('span', 'relay-channel-count', '');
    const total = element('span', 'relay-channel-total', '');
    channelButton.append(label, badge, total);
    channelButton.addEventListener('click', () => switchChannel(channel));
    channels.append(channelButton);
    buttons.set(channel, channelButton);
    channelBadges.set(channel, { badge, total });
    // 镜像和原生输入在同一网格，边框和补白只放在外框以保持两层字符落点一致。
    const frame = element('div', 'relay-editor-frame');
    const surface = element('div', 'relay-editor-surface');
    surface.id = `relayEditorSurface-${channel}`;
    surface.setAttribute('role', 'tabpanel');
    surface.setAttribute('aria-labelledby', channelButton.id);
    const mirror = element('div', 'relay-editor-mirror');
    mirror.setAttribute('aria-hidden', 'true');
    const input = element('textarea', 'relay-editor-input');
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', uiMsg('{0}提示词编辑区', label));
    input.setAttribute('autocapitalize', 'off');
    surface.append(mirror, input);
    frame.append(surface);
    root.insertBefore(frame, actions);
    views.set(channel, { frame, surface, mirror, input, aliases: new Map(), duplicates: new Map(), fallback: null, writing: false, replaying: false, before: null });
    bindInput(channel);
  }
  channels.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'positive' : event.key === 'End' ? 'negative'
      : session.channel === 'positive' ? 'negative' : 'positive';
    switchChannel(next); buttons.get(next).focus();
  });
  picsToggle.addEventListener('click', () => {
    picsExpanded = !picsExpanded;
    syncPicsVisibility();
  });
  function syncPicsFade() {
    const scrollWidth = pics.scrollWidth || 0, clientWidth = pics.clientWidth || 0, scrollLeft = pics.scrollLeft || 0;
    const overflow = scrollWidth > clientWidth + 2;
    picsWrap.classList.toggle('has-fade-left', overflow && scrollLeft > 4);
    picsWrap.classList.toggle('has-fade-right', overflow && scrollLeft + clientWidth < scrollWidth - 4);
  }
  pics.addEventListener('scroll', syncPicsFade, { passive: true });
  pics.addEventListener('wheel', event => {
    if ((pics.scrollWidth || 0) <= (pics.clientWidth || 0) + 1) return;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      event.preventDefault();
      pics.scrollLeft += event.deltaY;
      syncPicsFade();
    }
  }, { passive: false });

  /* 收放只改变例图区，不重画正文或改写选区，触屏查看后仍能继续编辑原位置。 */
  function syncPicsVisibility() {
    picsToggle.hidden = !picsCount;
    picsToggle.textContent = uiMsg('例图 {0}', picsCount);
    const hidden = !picsCount || (phoneQuery.matches && !picsExpanded);
    pics.hidden = hidden;
    picsWrap.hidden = hidden;
    picsToggle.setAttribute('aria-expanded', String(!hidden));
    if (!hidden) requestAnimationFrame(syncPicsFade);
  }
  function collapsePics() {
    picsExpanded = false;
    syncPicsVisibility();
  }

  const snapshot = input => ({ text: input.value, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection });
  // 展开后只有仍能对上原文的片段保留来源。手写、替换、换方案不会沿用同名素材的译文。
  function changed(start, end, inserted = []) {
    editVersion += 1;
    const v = view(), origins = new Map();
    if (v.origins?.size && Number.isInteger(start)) {
      const delta = v.input.value.length - here().text.length;
      for (const [at, ref] of v.origins) {
        if (at + ref.core.length <= start) origins.set(at,ref);
        else if (at >= end) origins.set(at+delta,ref);
      }
    }
    for (const {at,fold,body} of inserted) {
      if (fold.codexId !== 'community') continue;
      tokens(body).forEach((word,index) => origins.set(at+word.start,{fold,index,core:word.core}));
    }
    v.origins = origins;
    here().text = v.input.value;
    paint();
    onChange();
  }

  /* 唯一的程序写入口。正常路径完全使用原生撤销，仅命令失败后启用降级记录。 */
  function splice(start, end, text, caret, caretEnd, inserted) {
    const v = view(), input = v.input, before = snapshot(input);
    const next = before.text.slice(0, start) + text + before.text.slice(end);
    input.focus({ preventScroll: true });
    input.setSelectionRange(start, end);
    v.writing = true;
    try {
      let inserted = false;
      if (!v.fallback) {
        try { inserted = document.execCommand('insertText', false, text); } catch { /* 使用同一路降级 */ }
      }
      if (!inserted || input.value !== next) {
        v.fallback ||= { undo: [], redo: [] };
        input.value = next;
      }
      const at = caret ?? start + text.length;
      const to = caretEnd ?? at;
      input.setSelectionRange(at, to);
      if (v.fallback && !v.replaying && before.text !== next) {
        v.fallback.undo.push({ before, after: snapshot(input) });
        v.fallback.redo.length = 0;
      }
    } finally { v.writing = false; }
    changed(start, end, inserted);
  }

  function fallbackHistory(redo) {
    const v = view(), history = v.fallback;
    if (!history) return;
    const source = redo ? history.redo : history.undo;
    const record = source.pop();
    if (!record) return;
    const target = redo ? record.after : record.before;
    v.replaying = true;
    try {
      splice(0, v.input.value.length, target.text, target.start, target.end);
      v.input.setSelectionRange(target.start, target.end, target.direction);
    } finally { v.replaying = false; }
    (redo ? history.undo : history.redo).push(record);
    paint();
  }

  // 每个通道只缓存当前原文的词法结果。权限、译名、重复和折叠正文仍按当前状态核验。
  function getChannelTokens(channel = session.channel) {
    const current = session[channel] || here(), surface = views.get(channel) || view();
    if (surface.parsedText !== current.text) {
      surface.parsedText = current.text;
      surface.parsed = tokens(current.text);
    }
    return surface.parsed;
  }

  function currentToken(list = getChannelTokens()) {
    const input = view().input, a = input.selectionStart, b = input.selectionEnd;
    return list.find(t => a >= t.start && b <= t.end) || list.find(t => a >= t.start && a <= t.end) || null;
  }

  /* 旧方案可能把折叠占位符与普通文字连写，仍按词组块显示，正文和输出保持原样。 */
  function containsFold(t, folds = here().folds) {
    return Boolean(folds.get(t.fold)) || foldRanges(t.core).some(range => folds.has(range.name));
  }

  function syncChannelBadges(activeTokens) {
    for (const channel of ['positive', 'negative']) {
      const pair = channelBadges.get(channel);
      if (!pair) continue;
      const list = channel === session.channel && activeTokens ? activeTokens : getChannelTokens(channel);
      const total = list.length;
      const active = list.filter(t => !t.off).length;
      pair.badge.textContent = total ? String(active) : '';
      pair.total.textContent = total && active !== total ? `/${total}` : '';
    }
  }

  function syncSelectionVisual(cur = currentToken()) {
    const v = view(), input = v.input;
    const a = input.selectionStart, b = input.selectionEnd;
    const within = Boolean(panelActive && cur && a >= cur.start && b <= cur.end);
    const styled = Boolean(within && (containsFold(cur) || cur.mult > 1.001 || cur.mult < .999 || cur.off));
    const singleRange = Boolean(within && a !== b && (styled || containsFold(cur)));
    input.classList.toggle('is-single-token', singleRange);
    for (const span of v.mirror.querySelectorAll('.relay-token.is-current')) {
      span.classList.remove('is-current');
    }
    if (styled) {
      const activeSpan = v.mirror.querySelector(`.relay-token[data-start="${cur.start}"]`);
      if (activeSpan) activeSpan.classList.add('is-current');
    }
  }

  function meaning(t, fold) {
    if (fold) return fold.codexId === 'community' ? translate(t, fold, null, session.channel) : '';
    const ref = view().origins?.get(t.start);
    if (ref && t.core === ref.core && !isLocked(ref.fold)) return translate(t, ref.fold, ref.index, session.channel);
    return translate(t);
  }

  function paint() {
    const v = view();
    if (v.surface.classList.contains('is-composing')) return;
    const { text, folds } = here(), list = getChannelTokens(), cur = currentToken(list);
    const duplicates = analyzeOutput(text, folds, { dedupe: session.dedupe, isLocked, parsed: list }).duplicateDetails;
    v.duplicates = duplicates;
    const fragment = document.createDocumentFragment();
    // 只保留内容、位置、译名和标注都相同的连续前缀。不能只看文本：去重、权限和译名可独立变化。
    const previous = v.painted || [];
    const painted = [];
    let kept = 0;
    let at = 0, hasNote = false;
    for (const t of list) {
      const gap = text.slice(at, t.start);
      at = t.end;
      const fold = folds.get(t.fold), locked = Boolean(fold && isLocked(fold));
      const isFold = containsFold(t, folds);
      const duplicate = duplicates.get(t.start);
      const foldCount = fold && !locked ? tokens(fold.body).length : 0;
      const label = locked ? uiText('内容已锁定') : fold ? duplicate?.kind === 'group'
        ? uiMsg('合并{0}项', duplicate.count) : duplicate ? uiText('整组重复') : foldCount > 1 ? uiMsg('{0} 项', foldCount) : meaning(t, fold) : meaning(t);
      if (label) hasNote = true;
      const old = previous[kept];
      if (kept === painted.length && old && old.gap === gap && old.core === t.core && old.label === label
          && old.isFold === isFold && old.locked === locked && old.duplicate === duplicate?.kind
          && old.last?.parentNode === v.mirror) {
        painted.push(old);
        kept++;
        continue;
      }
      /* 首尾零宽守卫放在 span 外：「​~tag~​」「​#词组​」折行时零宽字符会单独留在上一行行尾，
         留在 span 里注音就挂到上一行，块和药丸还会在行尾多画一个空框。文字顺序不变，落点计数不受影响。 */
      const lead = t.core.match(/^​*/)[0], rest = t.core.slice(lead.length);
      const trail = rest.match(/​*$/)[0], body = rest.slice(0, rest.length - trail.length);
      const guarded = Boolean(body);
      if (gap) {
        if (/[,，]/.test(gap)) fragment.append(element('span', 'relay-sep', gap));
        else fragment.append(gap);
      }
      if (guarded && lead) fragment.append(lead);
      const span = element('span', 'relay-token');
      appendTokenText(span, guarded ? body : t.core);
      span.dataset.start = String(t.start);
      span.classList.toggle('is-fold', isFold);
      if (fold && !locked) span.dataset.fold = t.fold;
      span.classList.toggle('is-locked', Boolean(locked));
      span.classList.toggle('is-off', t.off);
      span.classList.toggle('is-up', t.mult > 1.001);
      span.classList.toggle('is-down', t.mult < .999);
      span.classList.toggle('is-duplicate', duplicate?.kind === 'token');
      span.classList.toggle('is-partial-duplicate', duplicate?.kind === 'group');
      if (label) span.append(element('span', 'zh', label));
      fragment.append(span);
      if (guarded && trail) fragment.append(trail);
      painted.push({ gap, core: t.core, label, isFold, locked, duplicate: duplicate?.kind, last: fragment.lastChild });
    }
    const tailGap = text.slice(at);
    if (tailGap) {
      if (/[,，]/.test(tailGap)) fragment.append(element('span', 'relay-sep', tailGap));
      else fragment.append(tailGap);
    }
    /* textarea 为末尾换行保留空行；哨兵不属于正文，也不参与落点下标。 */
    if (!text || text.endsWith('\n')) {
      const end = element('span', '', ZW); end.dataset.decoration = 'true'; fragment.append(end);
    }
    if (kept) {
      const last = previous[kept - 1].last;
      while (last.nextSibling) last.nextSibling.remove();
      v.mirror.append(fragment);
    } else v.mirror.replaceChildren(fragment);
    v.painted = painted;
    v.surface.classList.toggle('is-empty', !text);
    v.surface.classList.toggle('is-compact', !hasNote);
    syncChannelBadges(list);
    paintPics(list);
    paintPanel(cur, duplicates);
  }

  /* 保留原文分隔符（逗号、空格、换行）的原位调序，走单次 splice 维持原生 Ctrl+Z。 */
  function reorderToken(fromIndex, toIndex) {
    const text = here().text, list = getChannelTokens();
    if (fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length || fromIndex === toIndex) return;
    const prefix = text.slice(0, list[0].start);
    const suffix = text.slice(list.at(-1).end);
    const seps = [];
    for (let i = 0; i < list.length - 1; i += 1) seps.push(text.slice(list[i].end, list[i + 1].start));
    const cores = list.map(t => t.core);
    const [moved] = cores.splice(fromIndex, 1);
    cores.splice(toIndex, 0, moved);
    let rebuilt = prefix, targetStart = prefix.length;
    for (let i = 0; i < cores.length; i += 1) {
      if (i === toIndex) targetStart = rebuilt.length;
      rebuilt += cores[i];
      if (i < seps.length) rebuilt += seps[i];
    }
    rebuilt += suffix;
    const isFold = Boolean(list[fromIndex]?.fold);
    editingWeightStart = -1;
    commitPendingWeight = null;
    panelActive = true;
    splice(0, text.length, rebuilt, targetStart, isFold ? targetStart + moved.length : targetStart);
  }

  function toggleOffToken(t, { fromStrip = false } = {}) {
    if (!t) return;
    const next = t.off ? t.core.slice(2, -2) : `${OFF_OPEN}${t.core}${OFF_CLOSE}`;
    if (next === t.core) return;
    const input = view().input;
    const cur = panelActive ? currentToken() : null;
    const keepPanelOnThis = Boolean(cur && cur.start === t.start && cur.end === t.end);
    if (fromStrip && !keepPanelOnThis) {
      editingWeightStart = -1;
      commitPendingWeight = null;
      const prevStart = input.selectionStart, prevEnd = input.selectionEnd;
      const delta = next.length - t.core.length;
      let caretStart = t.start + next.length, caretEnd = caretStart;
      if (panelActive && cur) {
        if (t.end <= cur.start) { caretStart = prevStart + delta; caretEnd = prevEnd + delta; }
        else if (t.start >= cur.end) { caretStart = prevStart; caretEnd = prevEnd; }
      }
      splice(t.start, t.end, next, caretStart, caretEnd);
      return;
    }
    rewrite(t, next, { keepRange: Boolean(t.fold) });
  }

  /* 只在组名、图、停用、权重或顺序变了才重建，打字时不重新解码图片。 */
  function paintPics(list) {
    const { folds } = here(), seen = new Set(), items = [];
    list.forEach((t, tokenIndex) => {
      const fold = folds.get(t.fold);
      if (!fold?.image || isLocked(fold) || seen.has(t.fold)) return;
      seen.add(t.fold); items.push({ t, fold, tokenIndex });
    });
    const signature = JSON.stringify(items.map(({ t, fold, tokenIndex }) =>
      [t.fold, fold.image, t.off, formatMult(t.mult), tokenIndex]));
    picsCount = items.length;
    if (!picsCount) picsExpanded = false;
    syncPicsVisibility();
    if (signature === picsSignature) return;
    picsSignature = signature;
    hidePeek();
    closeImageDialog({ restoreFocus: false });
    pics.replaceChildren(...items.map(({ t, fold, tokenIndex }) => {
      const card = element('div', 'relay-pic');
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.dataset.fold = t.fold;
      card.dataset.tokenIndex = String(tokenIndex);
      card.classList.toggle('is-off', t.off);
      card.setAttribute('aria-label', uiMsg('选中 #{0}', t.fold));
      const box = element('div', 'relay-pic-box');
      const img = element('img', 'relay-pic-img');
      img.src = fold.image; img.alt = ''; img.draggable = false;
      box.append(img);
      if (Math.abs(t.mult - 1) >= .001) {
        const badge = element('span', `relay-pic-weight ${t.mult > 1 ? 'is-up' : 'is-down'}`, `×${formatMult(t.mult)}`);
        badge.setAttribute('aria-hidden', 'true');
        box.append(badge);
      }
      const eye = element('button', 'relay-pic-eye');
      eye.type = 'button';
      eye.title = t.off ? uiText('启用此词组') : uiText('停用此词组');
      eye.setAttribute('aria-label', `${t.off ? uiText('启用') : uiText('停用')} #${t.fold}`);
      eye.append(eyeSvg(t.off));
      eye.addEventListener('mousedown', event => event.preventDefault());
      eye.addEventListener('click', event => {
        event.stopPropagation();
        if (commitPendingWeight) commitPendingWeight({ quiet: true, keepSelection: false });
        const latest = getChannelTokens().find(item => item.fold === t.fold);
        if (latest) toggleOffToken(latest, { fromStrip: true });
      });
      box.append(eye);
      card.append(box, element('span', 'relay-pic-name', t.fold));
      let touch = false;
      card.addEventListener('pointerdown', event => { touch = event.pointerType !== 'mouse'; });
      card.addEventListener('mousedown', event => { if (!event.target.closest?.('.relay-pic-eye')) event.preventDefault(); });
      card.addEventListener('click', event => {
        if (event.target.closest?.('.relay-pic-eye')) return;
        selectFold(t.fold, { focus: !touch && !phoneQuery.matches });
      });
      card.addEventListener('keydown', event => {
        if (event.target !== card || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        selectFold(t.fold, { focus: !phoneQuery.matches });
      });
      card.addEventListener('pointerenter', event => {
        if (event.pointerType !== 'mouse') return;
        hot(t.fold, true); showPeek(card, t.fold);
      });
      card.addEventListener('pointerleave', () => { hot(t.fold, false); if (!peekPinned) hidePeek(); });
      card.draggable = !phoneQuery.matches;
      card.addEventListener('dragstart', event => {
        if (phoneQuery.matches || event.target?.closest?.('.relay-pic-eye')) { event.preventDefault(); return; }
        dragPicIndex = tokenIndex;
        event.dataTransfer?.setData(PIC_DRAG_MIME, String(tokenIndex));
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        hidePeek();
        requestAnimationFrame(() => { if (card.isConnected && dragPicIndex === tokenIndex) card.classList.add('is-dragging'); });
      });
      card.addEventListener('dragend', () => {
        dragPicIndex = -1;
        card.classList.remove('is-dragging');
        for (const node of pics.children) node.classList.remove('drop-before', 'drop-after');
      });
      card.addEventListener('dragover', event => {
        if (dragPicIndex < 0 || dragPicIndex === tokenIndex) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        const rect = card.getBoundingClientRect();
        const before = event.clientX < rect.left + rect.width / 2;
        card.classList.toggle('drop-before', before);
        card.classList.toggle('drop-after', !before);
      });
      card.addEventListener('dragleave', () => card.classList.remove('drop-before', 'drop-after'));
      card.addEventListener('drop', event => {
        if (dragPicIndex < 0) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = card.getBoundingClientRect();
        const before = event.clientX < rect.left + rect.width / 2;
        const from = dragPicIndex;
        let to = before ? tokenIndex : tokenIndex + 1;
        if (from < to) to -= 1;
        dragPicIndex = -1;
        for (const node of pics.children) node.classList.remove('drop-before', 'drop-after');
        if (from !== to) reorderToken(from, to);
      });
      return card;
    }));
    requestAnimationFrame(syncPicsFade);
  }
  function hot(name, on) {
    for (const span of view().mirror.querySelectorAll('.relay-token[data-fold]')) {
      if (span.dataset.fold === name) span.classList.toggle('is-hot', on);
    }
  }
  /* 触屏点卡不聚焦输入框，免得只是想看图却弹出软键盘；面板照样按选区出。 */
  function selectFold(name, { focus = true } = {}) {
    if (commitPendingWeight) commitPendingWeight({ quiet: true, keepSelection: false });
    const t = getChannelTokens().find(item => item.fold === name);
    if (!t) return null;
    editingWeightStart = -1;
    commitPendingWeight = null;
    const { input, surface, mirror } = view();
    if (focus) input.focus({ preventScroll: true });
    input.setSelectionRange(t.start, t.end);
    panelActive = true;
    paintPanel(currentToken(), view().duplicates);
    const span = mirror.querySelector(`.relay-token[data-start="${t.start}"]`);
    if (span) {
      const top = span.offsetTop, bottom = top + span.offsetHeight + 18;
      if (top < surface.scrollTop) surface.scrollTop = Math.max(0, top - 8);
      else if (bottom > surface.scrollTop + surface.clientHeight) surface.scrollTop = bottom - surface.clientHeight;
    }
    return t;
  }
  function markPics(t) {
    const current = !panel.hidden && t?.fold;
    for (const card of pics.children) card.classList.toggle('is-current', Boolean(current) && card.dataset.fold === current);
  }

  /* 放大的例图挂在 body 上：方案区是滚动容器，挂在里面会被裁；层级在侧栏之上、灯箱之下。
     桌面优先放在侧栏左边，不盖住正在看的正文；窄屏水平居中，放在触发点下方或上方。 */
  let peek = null, peekImg = null, peekCaption = null, peekAnchor = null, peekPinned = false;
  function showPeek(anchor, name, { pinned = false } = {}) {
    if (phoneQuery.matches) return;
    const fold = here().folds.get(name);
    if (!fold?.image || isLocked(fold)) { hidePeek(); return; }
    if (!peek) {
      peek = element('div', 'relay-pic-peek');
      peek.setAttribute('aria-hidden', 'true');
      peekImg = element('img', ''); peekImg.alt = ''; peekImg.draggable = false;
      peekCaption = element('span', 'relay-pic-peek-name');
      peek.append(peekImg, peekCaption);
      peekImg.addEventListener('load', () => { if (peekAnchor) placePeek(peekAnchor); });
      document.body.append(peek);
    }
    peekAnchor = anchor; peekPinned = pinned;
    peekImg.src = fold.image;
    peekCaption.textContent = fold.title || name;
    peek.hidden = false;
    placePeek(anchor);
  }
  /* 收起时连图和标题一起清掉：撤权后被锁的标题与缩略图不能留在 DOM 里。 */
  function hidePeek() {
    peekAnchor = null; peekPinned = false;
    if (!peek) return;
    peek.hidden = true;
    peekImg.removeAttribute('src');
    peekCaption.textContent = '';
  }
  function placePeek(anchor) {
    if (!peek || peek.hidden || !anchor.isConnected) return;
    const a = anchor.getBoundingClientRect(), rail = root.closest('.tag-relay-rail')?.getBoundingClientRect() || a;
    const w = peek.offsetWidth, h = peek.offsetHeight, gap = 10;
    const clamp = (value, max) => Math.max(8, Math.min(value, max));
    let left, top;
    if (rail.left - gap - w >= 8) { left = rail.left - gap - w; top = a.top - 8; }
    else {
      left = (innerWidth - w) / 2;
      top = a.bottom + gap + h <= innerHeight - 8 ? a.bottom + gap : a.top - gap - h;
    }
    peek.style.left = `${clamp(left, innerWidth - w - 8)}px`;
    peek.style.top = `${clamp(top, innerHeight - h - 8)}px`;
  }
  document.addEventListener('pointerdown', event => {
    if (peekPinned && !peekAnchor?.contains(event.target)) hidePeek();
  }, true);
  document.addEventListener('scroll', () => { if (peekAnchor) hidePeek(); }, { capture: true, passive: true });
  window.addEventListener('resize', () => { if (peekAnchor) hidePeek(); });

  /* 手机用独立的大图层；正文操作区只保留入口，不再挤进一张重复缩略图。 */
  let imageDialog = null, imageFull = null, imageTitle = null, imageTrigger = null;
  function showImageDialog(trigger, name) {
    const fold = here().folds.get(name);
    if (!phoneQuery.matches || !fold?.image || isLocked(fold)) return;
    hidePeek();
    if (!imageDialog) {
      imageDialog = element('dialog', 'relay-image-dialog');
      imageDialog.setAttribute('aria-modal', 'true');
      imageDialog.setAttribute('aria-labelledby', 'relayImageTitle');
      const header = element('div', 'relay-image-header');
      imageTitle = element('span', 'relay-image-title');
      imageTitle.id = 'relayImageTitle';
      const close = element('button', 'relay-image-close', uiText('关闭'));
      close.type = 'button';
      close.setAttribute('aria-label', uiText('关闭例图预览'));
      close.addEventListener('click', () => closeImageDialog());
      header.append(imageTitle, close);
      imageFull = element('img', 'relay-image-full');
      imageFull.alt = ''; imageFull.draggable = false;
      imageDialog.append(header, imageFull);
      imageDialog.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        event.preventDefault(); event.stopPropagation(); closeImageDialog();
      });
      imageDialog.addEventListener('cancel', event => {
        event.preventDefault(); event.stopPropagation(); closeImageDialog();
      });
      /* 从图内拖到遮罩不算关闭，只有起落点都在遮罩才收起。 */
      let backdropPress = false;
      const outside = event => {
        const rect = imageDialog.getBoundingClientRect();
        return event.target === imageDialog && (event.clientX < rect.left || event.clientX > rect.right
          || event.clientY < rect.top || event.clientY > rect.bottom);
      };
      imageDialog.addEventListener('pointerdown', event => { backdropPress = outside(event); });
      imageDialog.addEventListener('click', event => {
        const dismiss = backdropPress && outside(event);
        backdropPress = false;
        if (dismiss) closeImageDialog();
      });
      imageDialog.addEventListener('close', () => {
        if (!imageDialog.open) clearImagePreview();
      });
      document.body.append(imageDialog);
    }
    imageTrigger = trigger;
    imageFull.src = fold.image;
    imageTitle.textContent = fold.title || name;
    /* 让 dialog 记住按钮而非 textarea，关闭预览不能再次弹出软键盘。 */
    trigger.focus({ preventScroll: true });
    if (!imageDialog.open) imageDialog.showModal();
  }
  function clearImagePreview() {
    imageTrigger = null;
    imageFull?.removeAttribute('src');
    if (imageTitle) imageTitle.textContent = '';
  }
  function closeImageDialog({ restoreFocus = true } = {}) {
    if (!imageDialog) return;
    const trigger = imageTrigger, wasOpen = imageDialog.open;
    if (wasOpen) imageDialog.close();
    clearImagePreview();
    if (wasOpen && restoreFocus) {
      const target = trigger?.isConnected ? trigger : picsToggle.hidden ? buttons.get(session.channel) : picsToggle;
      target.focus({ preventScroll: true });
    }
  }
  function resetImageView() {
    collapsePics(); hidePeek(); closeImageDialog({ restoreFocus: false });
  }
  phoneQuery.addEventListener?.('change', () => {
    const active = document.activeElement;
    const needsFocus = imageDialog?.contains(active) || (phoneQuery.matches
      ? pics.contains(active) || active?.classList.contains('relay-token-pic')
      : active === picsToggle || active?.classList.contains('relay-token-view-pic'));
    resetImageView();
    /* 跨断点会隐藏刚才的看图入口，回到稳定的通道按钮；普通收起不抢编辑焦点。 */
    if (needsFocus) buttons.get(session.channel).focus({ preventScroll: true });
  });
  root.closest('.tag-relay-rail')?.addEventListener('relayclose', resetImageView);

  function rewrite(t, next, { keepRange = false } = {}) {
    if (next === t.core) return;
    editingWeightStart = -1;
    commitPendingWeight = null;
    if (keepRange) {
      splice(t.start, t.end, next, t.start, t.start + next.length);
      return;
    }
    const offset = view().input.selectionStart - t.start;
    splice(t.start, t.end, next, t.start + Math.min(Math.max(0, offset), next.length));
  }
  function wrapped(t, body, weight = t.mult) {
    const fold = here().folds.get(t.fold);
    if (weight <= 0 && fold && wrapWeighted(fold.body, weight) === null) return t.core;
    const value = wrapWeighted(body, weight);
    if (value === null) return t.core;
    return t.off ? `${OFF_OPEN}${value}${OFF_CLOSE}` : value;
  }
  function remove(t) {
    const text = here().text;
    let a = t.segStart, b = t.segEnd;
    if (SEP.test(text[b] || '')) b += 1;
    else if (SEP.test(text[a - 1] || '')) a -= 1;
    editingWeightStart = -1;
    commitPendingWeight = null;
    splice(a, b, '', a);
  }
  function expand(t) {
    const fold = here().folds.get(t.fold);
    if (!fold || isLocked(fold)) return;
    const enabled = t.off ? t.core.slice(2, -2) : t.core;
    const body = outputOf(enabled, here().folds, { dedupe: false, isLocked });
    const replacement = t.off ? `${OFF_OPEN}${body}${OFF_CLOSE}` : body;
    const channel = session.channel;
    expansions.set(`${channel}:${replacement}`, { name: t.fold, core: t.core });
    editingWeightStart = -1;
    commitPendingWeight = null;
    panelActive = false;
    splice(t.start, t.end, replacement, t.start + (t.off ? 2 : 0), undefined, [{at:t.start,fold,body:replacement}]);
    const version = editVersion;
    notify(uiMsg('已展开 #{0}', t.fold), { label: uiText('撤销'), onClick: () => {
      if (version !== editVersion || channel !== session.channel || isLocked(fold)) return false;
      splice(t.start, t.start + replacement.length, t.core, t.start + t.core.length);
      return true;
    }, failureMessage: uiText('内容已有变化，可选中文本折叠回词组') });
  }
  function selectedFold({ complete = false } = {}) {
    const input = view().input;
    let start = input.selectionStart, end = input.selectionEnd;
    if (complete && start !== end) {
      /* 折叠以完整 tag 为单位，包含权重外壳；首尾逗号和空白留在正文，避免占位符粘字。 */
      const selected = tokens(input.value).filter(t => start < t.end && end > t.start);
      if (selected.length) { start = selected[0].start; end = selected.at(-1).end; }
      else start = end;
    }
    const text = input.value.slice(start, end);
    const expanded = expansions.get(`${session.channel}:${text}`);
    const match = expanded || [...here().folds].map(([name, fold]) => ({ name, fold }))
      .find(item => item.fold.body === text);
    return { text, start, end,
      match: match && !isLocked(here().folds.get(match.name)) ? match : null };
  }
  async function foldSelection(event) {
    const selected = selectedFold({ complete: true }), channel = session.channel, version = editVersion;
    if (!selected.text.trim() || foldRanges(selected.text).length) {
      notify(uiText('先选中要折叠的普通文本')); return;
    }
    let { match } = selected;
    /* 新组的正文会清理零宽守卫，不能把停用项变回启用；折叠回原外壳仍可无损恢复。 */
    if (!match?.core && tokens(selected.text).some(t => t.off)) {
      notify(uiText('先启用选中的 tag，再折叠为词组')); return;
    }
    if (!match) {
      const proposed = await requestName({ before: panel, trigger: event?.currentTarget || view().input });
      if (!proposed || version !== editVersion || channel !== session.channel) return;
      const base = scrub(proposed).replaceAll('#', '').trim() || uiText('词组');
      let name = base, count = 2;
      while (here().folds.has(name)) name = `${base} ${count++}`;
      here().folds.set(name, { body: scrub(selected.text), title: name, kind: 'block',
        accessKnown: true, access: { nsfw: false, r18g: false }, characters: [], addedAt: new Date().toISOString() });
      match = { name };
    }
    if (isLocked(here().folds.get(match.name))) return;
    editingWeightStart = -1;
    commitPendingWeight = null;
    panelActive = false;
    splice(selected.start, selected.end, match.core || `${ZW}#${match.name}${ZW}`);
  }
  function paintPanel(t, duplicates = view().duplicates) {
    if (view().selecting) return;
    renderPanel(t, duplicates);
    syncSelectionVisual(t);
    markPics(t);
    if (peekAnchor && !peekAnchor.isConnected) hidePeek();
  }
  function renderPanel(t, duplicates) {
    const selected = selectedFold();
    const hasSelection = Boolean(selected.text.trim());
    /* 原子词组被自动选中仍是单条操作，不能误入“折叠选区”。 */
    const singleFold = t?.fold && selected.start >= t.start && selected.end <= t.end;
    panel.hidden = !panelActive || (!t && !hasSelection);
    if (panel.hidden) {
      editingWeightStart = -1;
      commitPendingWeight = null;
      if (panel.childNodes.length) panel.replaceChildren();
      return;
    }
    const list = getChannelTokens();
    const tokenIndex = t ? list.findIndex(item => item.start === t.start) : -1;
    const editingThisWeight = Boolean(t && editingWeightStart === t.start);
    if (!editingThisWeight) commitPendingWeight = null;
    const signature = JSON.stringify([session.channel, editVersion, selected.start, selected.end, t?.core,
      tokenIndex, list.length, editingThisWeight,
      duplicates.get(t?.start), t?.fold && isLocked(here().folds.get(t.fold))]);
    /* selectionchange / pointerup / click 可能连发。不要在按下动作按钮后重建它。 */
    if (signature === panelSignature && panel.childNodes.length) return;
    panelSignature = signature;
    panel.replaceChildren();
    panel.classList.remove('has-pic');
    panelHost = panel;
    /* 选中态：面板整块换成「已选 N 项 + 折叠」，不再并列 tag 操作。 */
    if (hasSelection && !singleFold) {
      panel.append(element('span', 'relay-token-name', uiMsg('已选 {0} 项', tokens(selected.text).length || 1)));
      if (foldRanges(selected.text).length) {
        panel.append(element('span', 'relay-token-meaning', uiText('先展开选中的词组，再合并文本')));
        button(uiText('展开所选词组'), () => {
          let body = selected.text;
          const inserted = [];
          for (const token of tokens(body).reverse()) {
            const fold = here().folds.get(token.fold);
            if (!fold || isLocked(fold)) continue;
            const enabled = token.off ? token.core.slice(2, -2) : token.core;
            const expanded = outputOf(enabled, here().folds, { dedupe: false, isLocked });
            const value = token.off ? `${OFF_OPEN}${expanded}${OFF_CLOSE}` : expanded;
            for (const item of inserted) item.at += value.length - (token.end - token.start);
            inserted.push({ at:selected.start + token.start, fold, body:value });
            body = body.slice(0, token.start) + value + body.slice(token.end);
          }
          splice(selected.start, selected.end, body, undefined, undefined, inserted);
          view().input.setSelectionRange(selected.start, selected.start + body.length);
          panelActive = true; paintPanel(currentToken());
        }).disabled = foldRanges(selected.text).some(range => isLocked(here().folds.get(range.name)));
        return;
      }
      const match = selectedFold({ complete: true }).match;
      const name = match ? uiMsg('折叠回 #{0}', match.name) : uiText('折叠为词组');
      button(name, foldSelection);
      return;
    }
    if (!t) return;
    const fold = here().folds.get(t.fold), locked = fold && isLocked(fold);
    /* 带图的词组：例图在左，名字和动作在右。点图钉住放大图，悬停只临时看。 */
    let box = panel;
    if (fold?.image && !locked) {
      const pic = element('button', 'relay-token-pic');
      pic.type = 'button';
      pic.setAttribute('aria-label', uiMsg('放大 #{0} 的例图', t.fold));
      const img = element('img', ''); img.src = fold.image; img.alt = ''; img.draggable = false;
      pic.append(img);
      pic.addEventListener('mousedown', event => event.preventDefault());
      pic.addEventListener('click', () => {
        if (peekPinned && peekAnchor === pic) hidePeek(); else showPeek(pic, t.fold, { pinned: true });
      });
      pic.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !peekPinned) return;
        event.preventDefault(); event.stopPropagation(); hidePeek();
      });
      pic.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse' && !peekPinned) showPeek(pic, t.fold); });
      pic.addEventListener('pointerleave', () => { if (!peekPinned) hidePeek(); });
      box = panelHost = element('div', 'relay-token-body');
      panel.append(pic, box);
      panel.classList.add('has-pic');
    }
    const headRow = element('div', 'relay-token-head-row');
    const name = element('span', 'relay-token-name', locked ? uiText('内容已锁定') : fold ? `#${t.fold}` : t.name);
    /* 面板头是被点中那一个的放大版：同形同色。锁定时只留文字。 */
    if (!locked) {
      name.classList.add('is-token');
      name.classList.toggle('is-fold', containsFold(t));
      name.classList.toggle('is-off', t.off);
      name.classList.toggle('is-up', t.mult > 1.001);
      name.classList.toggle('is-down', t.mult < .999);
    }
    headRow.append(name);
    const duplicate = duplicates.get(t.start);
    const foldCount = fold && !locked ? tokens(fold.body).length : 0;
    const note = duplicate?.kind === 'group' ? uiMsg('组内 {0} 个 tag 会在输出时合并', duplicate.count)
      : duplicate ? uiMsg('{0}重复，输出时与第 {1} 项合并', fold ? uiText('整组') : uiText('此 tag'), duplicate.firstOrdinal)
        : fold ? (foldCount > 1 ? uiMsg('{0} 项', foldCount)
          : [fold.body, !locked && meaning(t,fold)].filter(Boolean).join(' · ')) : meaning(t);
    if (!locked && note) headRow.append(element('span', 'relay-token-meaning', note));
    box.append(headRow);
    if (fold?.image && !locked) {
      const showImage = button(uiText('看例图'), () => showImageDialog(showImage, t.fold), box);
      showImage.classList.add('relay-token-view-pic');
      showImage.setAttribute('aria-haspopup', 'dialog');
      showImage.setAttribute('aria-label', uiMsg('查看 #{0} 的例图', t.fold));
    }
    if (!locked) {
      const keepRange = Boolean(fold);
      const tokenAt = start => getChannelTokens().find(item => item.start === start) || null;
      const runWithLatest = (fn, { commitWeight = true } = {}) => () => {
        if (commitWeight && commitPendingWeight) commitPendingWeight({ keepSelection: false });
        else { editingWeightStart = -1; commitPendingWeight = null; }
        const latest = tokenAt(t.start);
        if (latest) fn(latest);
      };
      if (list.length > 1) {
        const order = element('span', 'relay-token-order');
        box.append(order);
        const prev = button('←', runWithLatest(latest => {
          const all = getChannelTokens();
          const idx = all.findIndex(item => item.start === latest.start);
          if (idx > 0) reorderToken(idx, idx - 1);
        }), order);
        prev.title = uiText('前移一位'); prev.setAttribute('aria-label', uiText('前移一位'));
        prev.disabled = tokenIndex <= 0;
        const next = button('→', runWithLatest(latest => {
          const all = getChannelTokens();
          const idx = all.findIndex(item => item.start === latest.start);
          if (idx >= 0 && idx < all.length - 1) reorderToken(idx, idx + 1);
        }), order);
        next.title = uiText('后移一位'); next.setAttribute('aria-label', uiText('后移一位'));
        next.disabled = tokenIndex < 0 || tokenIndex >= list.length - 1;
      }
      /* 权重放一组：面板变窄时整组换行，− 和 + 不会被拆到两行；倍率本身可点按直输。 */
      const weight = element('span', 'relay-token-weight');
      box.append(weight);
      // 按十分位整数加减，按钮始终落在 0.1 刻度，避免浮点尾数累积。
      const dec = button('−', runWithLatest(latest => rewrite(latest, wrapped(latest, latest.body, (Math.round(latest.mult * 10) - 1) / 10), { keepRange })), weight);
      dec.classList.add('is-step'); dec.setAttribute('aria-label', uiText('降低权重'));
      if (editingThisWeight) {
        const multInput = element('input', 'relay-mult-input');
        multInput.type = 'number';
        multInput.step = '0.05';
        multInput.value = formatMult(t.mult);
        multInput.setAttribute('aria-label', uiText('输入倍率'));
        let done = false;
        const commit = ({ quiet = false, keepSelection = true } = {}) => {
          if (done) return 0;
          done = true;
          editingWeightStart = -1;
          commitPendingWeight = null;
          const latest = tokenAt(t.start) || t;
          const val = Number.parseFloat(multInput.value);
          if (Number.isFinite(val) && Math.abs(val - latest.mult) >= .0001) {
            const nextCore = wrapped(latest, latest.body, val);
            if (nextCore === latest.core) {
              if (!quiet) notify(uiText('当前复杂权重语法无法直接改写倍率'));
              if (keepSelection) paintPanel(latest, duplicates);
              return 0;
            }
            const delta = nextCore.length - latest.core.length;
            if (keepSelection) rewrite(latest, nextCore, { keepRange });
            else splice(latest.start, latest.end, nextCore, latest.start + nextCore.length, latest.start + nextCore.length);
            return delta;
          }
          if (keepSelection) paintPanel(latest, duplicates);
          return 0;
        };
        commitPendingWeight = commit;
        multInput.addEventListener('keydown', event => {
          if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); commit(); }
          else if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation();
            done = true; editingWeightStart = -1; commitPendingWeight = null; paintPanel(t, duplicates);
            panel.querySelector('.relay-token-mult')?.focus?.({ preventScroll: true });
          }
        });
        multInput.addEventListener('blur', () => commit());
        weight.append(multInput);
        requestAnimationFrame(() => { multInput.focus({ preventScroll: true }); multInput.select?.(); });
      } else {
        const mult = button(`×${formatMult(t.mult)}`, () => {
          editingWeightStart = t.start;
          paintPanel(t, duplicates);
        }, weight);
        mult.classList.add('relay-token-mult');
        mult.classList.toggle('is-up', t.mult > 1.001);
        mult.classList.toggle('is-down', t.mult < .999);
        mult.title = uiText('点击直接输入倍率');
        mult.setAttribute('aria-label', uiMsg('当前倍率 {0}，点击输入数字', formatMult(t.mult)));
      }
      const inc = button('+', runWithLatest(latest => rewrite(latest, wrapped(latest, latest.body, (Math.round(latest.mult * 10) + 1) / 10), { keepRange })), weight);
      inc.classList.add('is-step'); inc.setAttribute('aria-label', uiText('提高权重'));
      if (Math.abs(t.mult - 1) >= .001) {
        const reset = button('×1', runWithLatest(latest => rewrite(latest, wrapped(latest, latest.body, 1), { keepRange }), { commitWeight: false }), weight);
        reset.title = uiText('清除权重'); reset.setAttribute('aria-label', uiText('清除权重'));
      }
      const actGroup = element('span', 'relay-token-actions');
      box.append(actGroup);
      panelHost = actGroup;
      button(t.off ? uiText('启用') : uiText('禁用'), runWithLatest(latest => toggleOffToken(latest)));
      if (fold) {
        button(uiText('展开'), runWithLatest(latest => expand(latest)));
        if (fold.codexId && fold.entryId) {
          const link = element('a', 'relay-token-source', uiText('查看来源'));
          link.href = `/share/${encodeURIComponent(fold.codexId)}/${encodeURIComponent(fold.entryId)}`;
          link.target = '_blank'; link.rel = 'noopener noreferrer'; actGroup.append(link);
        }
      }
    }
    const del = button(uiText('删除'), () => {
      editingWeightStart = -1;
      commitPendingWeight = null;
      const latest = getChannelTokens().find(item => item.start === t.start) || t;
      remove(latest);
    });
    del.classList.add('is-danger');
  }

  function atomicSelection() {
    const v = view(), input = v.input;
    if (document.activeElement !== input || v.writing || v.selecting || v.surface.classList.contains('is-composing')) return;
    let a = input.selectionStart, b = input.selectionEnd;
    const list = tokens(input.value);
    for (const range of foldRanges(input.value)) {
      const token = list.find(t => t.fold === range.name && t.start <= range.start && t.end >= range.end);
      const start = token ? token.start : range.start;
      const end = token ? token.end : range.end;
      if (a === b && a > start && a < end) { a = start; b = end; }
      else {
        if (a > start && a < end) a = start;
        if (b > start && b < end) b = end;
      }
    }
    if (a !== input.selectionStart || b !== input.selectionEnd) input.setSelectionRange(a, b, input.selectionDirection);
  }

  function deleteAtomic(backwards) {
    const input = view().input;
    const a = input.selectionStart, b = input.selectionEnd;
    const list = tokens(input.value);
    const hit = foldRanges(input.value).find(r => {
      const t = list.find(t => t.fold === r.name && t.start <= r.start && t.end >= r.end);
      return a === b ? backwards ? a === r.end || a === t?.end : a === r.start || a === t?.start
        : a < r.end && b > r.start;
    });
    if (!hit) return false;
    const t = tokens(input.value).find(t => t.fold === hit.name && t.start <= hit.start && t.end >= hit.end);
    const start = Math.min(a, t?.start ?? hit.start), end = Math.max(b, t?.end ?? hit.end);
    splice(start, end, '', start);
    return true;
  }

  /* mirror 的零宽字符算下标，注音和末尾哨兵不算；临时穿透 textarea 后立即恢复。 */
  function offsetAtPoint(x, y) {
    const { input, mirror } = view();
    const oldInput = input.style.pointerEvents, oldMirror = mirror.style.pointerEvents;
    try {
      input.style.pointerEvents = 'none'; mirror.style.pointerEvents = 'auto';
      const caret = document.caretPositionFromPoint?.(x, y);
      const range = caret ? null : document.caretRangeFromPoint?.(x, y);
      const node = caret?.offsetNode || range?.startContainer;
      const offset = caret?.offset ?? range?.startOffset ?? 0;
      if (!node || !mirror.contains(node)) return input.selectionStart;
      const marker = document.createRange(); marker.setStart(mirror, 0); marker.setEnd(node, offset);
      const copy = marker.cloneContents();
      copy.querySelectorAll('.zh,.pic,[data-decoration]').forEach(el => el.remove());
      return Math.min(input.value.length, copy.textContent.length);
    } finally { input.style.pointerEvents = oldInput; mirror.style.pointerEvents = oldMirror; }
  }

  function insertionAt(at) {
    const text = view().input.value;
    at = Math.max(0, Math.min(at, text.length));
    const hit = foldRanges(text).find(r => at > r.start && at < r.end);
    if (!hit) return at;
    const token = tokens(text).find(t => t.fold === hit.name && t.start <= hit.start && t.end >= hit.end);
    return at - hit.start < hit.end - at ? token?.start ?? hit.start : token?.end ?? hit.end;
  }

  function bindInput(channel) {
    const v = views.get(channel), input = v.input;
    let pointerStart = null;
    input.addEventListener('compositionstart', () => {
      v.before = snapshot(input);
      v.surface.classList.add('is-composing');
    });
    input.addEventListener('compositionend', () => {
      if (v.fallback && v.before && v.before.text !== input.value) {
        v.fallback.undo.push({ before: v.before, after: snapshot(input) }); v.fallback.redo.length = 0;
      }
      v.before = null;
      v.surface.classList.remove('is-composing'); changed();
    });
    input.addEventListener('beforeinput', event => {
      if (v.writing || event.isComposing) return;
      if (event.data && scrub(event.data) !== event.data) {
        event.preventDefault(); atomicSelection(); splice(input.selectionStart, input.selectionEnd, scrub(event.data)); return;
      }
      if (v.fallback && ['historyUndo', 'historyRedo'].includes(event.inputType)) {
        event.preventDefault(); fallbackHistory(event.inputType === 'historyRedo'); return;
      }
      if (['deleteContentBackward', 'deleteContentForward'].includes(event.inputType) && deleteAtomic(event.inputType === 'deleteContentBackward')) event.preventDefault();
      v.before = snapshot(input);
    });
    input.addEventListener('input', event => {
      if (v.writing) return;
      session[channel].text = input.value;
      if (event.isComposing || v.surface.classList.contains('is-composing')) return;
      if (v.fallback && v.before && v.before.text !== input.value) {
        v.fallback.undo.push({ before: v.before, after: snapshot(input) }); v.fallback.redo.length = 0;
      }
      v.before = null;
      panelActive = false;
      changed();
    });
    input.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape' && panelActive) {
        event.preventDefault(); event.stopPropagation(); panelActive = false; paintPanel(null); return;
      }
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) panelActive = true;
      if (v.fallback && (event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
        event.preventDefault(); fallbackHistory(event.shiftKey || event.key.toLowerCase() === 'y'); return;
      }
      if (['Backspace', 'Delete'].includes(event.key) && deleteAtomic(event.key === 'Backspace')) { event.preventDefault(); return; }
      if (!event.shiftKey && !event.ctrlKey && !event.metaKey && input.selectionStart === input.selectionEnd && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        const at = input.selectionStart, right = event.key === 'ArrowRight', list = tokens(input.value);
        const span = foldRanges(input.value).map(r => {
          const token = list.find(t => t.fold === r.name && t.start <= r.start && t.end >= r.end);
          return token ? { start: token.start, end: token.end } : r;
        }).find(r => right ? at >= r.start && at < r.end : at > r.start && at <= r.end);
        if (span) { event.preventDefault(); input.setSelectionRange(right ? span.end : span.start, right ? span.end : span.start); paintPanel(currentToken(), v.duplicates); }
      }
    });
    input.addEventListener('paste', event => {
      const text = event.clipboardData?.getData('text/plain');
      if (text === undefined) return;
      event.preventDefault(); atomicSelection(); splice(input.selectionStart, input.selectionEnd, scrub(text));
    });
    for (const type of ['copy', 'cut']) input.addEventListener(type, event => {
      atomicSelection();
      const text = input.value.slice(input.selectionStart, input.selectionEnd);
      if (!text.includes(ZW)) return;
      event.preventDefault();
      event.clipboardData?.setData('text/plain', outputOf(text, session[channel].folds, { dedupe: false, isLocked }));
      if (type === 'cut') splice(input.selectionStart, input.selectionEnd, '');
    });
    input.addEventListener('focus', () => {
      if (phoneQuery.matches) collapsePics();
      root.closest('.tag-relay-rail')?.classList.add('is-editing');
    });
    input.addEventListener('blur', () => root.closest('.tag-relay-rail')?.classList.remove('is-editing'));
    input.addEventListener('pointerdown', event => {
      pointerStart = { x: event.clientX, y: event.clientY, moved: false };
      if (commitPendingWeight) {
        const clickedAt = offsetAtPoint(event.clientX, event.clientY);
        const editAt = editingWeightStart;
        const delta = commitPendingWeight({ quiet: true, keepSelection: false });
        const targetAt = Math.max(0, Math.min(input.value.length, editAt >= 0 && clickedAt > editAt ? clickedAt + delta : clickedAt));
        input.setSelectionRange(targetAt, targetAt);
      }
      editingWeightStart = -1;
      commitPendingWeight = null;
      v.selecting = true;
      paintPanel(currentToken(), v.duplicates);
    });
    input.addEventListener('pointermove', event => {
      if (pointerStart && Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 4) pointerStart.moved = true;
    });
    document.addEventListener('pointerup', () => {
      if (!v.selecting) return;
      v.selecting = false;
      panelActive = document.activeElement === input;
      atomicSelection(); paintPanel(currentToken(), v.duplicates);
    });
    input.addEventListener('pointercancel', () => { pointerStart = null; v.selecting = false; });
    input.addEventListener('click', event => {
      const direct = pointerStart && !pointerStart.moved && event.detail === 1
        && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
      pointerStart = null;
      /* 等原生拖选结束再更新面板，单击只选词条，不改正文。 */
      if (direct) atomicSelection();
      panelActive = true;
      paintPanel(currentToken(), v.duplicates);
    });
    /* 展开词组是双击。单击已经让位给「选中这个 tag」，不能再兼任展开。 */
    input.addEventListener('dblclick', event => {
      const at = offsetAtPoint(event.clientX, event.clientY);
      const fold = foldRanges(input.value).find(r => at >= r.start && at < r.end);
      const token = fold && tokens(input.value).find(t => t.fold === fold.name && t.start <= fold.start && t.end >= fold.end);
      if (token) { event.preventDefault(); expand(token); }
    });
    input.addEventListener('keyup', () => { atomicSelection(); paintPanel(currentToken(), v.duplicates); });
    v.surface.addEventListener('dragover', event => {
      if (![...(event.dataTransfer?.types || [])].some(type => [SOURCE_MIME, 'text/plain'].includes(type))) return;
      event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
    });
    v.surface.addEventListener('drop', event => {
      const raw = event.dataTransfer?.getData(SOURCE_MIME);
      const plain = event.dataTransfer?.getData('text/plain');
      if (!raw && !plain) return;
      event.preventDefault(); event.stopPropagation();
      const at = offsetAtPoint(event.clientX, event.clientY);
      if (!raw) { const landing = insertionAt(at); splice(landing, landing, scrub(plain)); return; }
      try { const source = JSON.parse(raw); if (source && !isLocked(source)) onSourceDrop?.(source, { at, focus: true }); } catch { /* 外部拖入的损坏载荷不进入会话 */ }
    });
  }

  function switchChannel(next) {
    if (!views.has(next)) return;
    if (commitPendingWeight) commitPendingWeight({ quiet: true, keepSelection: false });
    resetImageView();
    editingWeightStart = -1;
    commitPendingWeight = null;
    session.channel = next;
    panelActive = false;
    for (const [channel, v] of views) {
      v.frame.hidden = channel !== next;
      v.surface.hidden = channel !== next;
      const on = channel === next;
      const channelButton = buttons.get(channel);
      channelButton.setAttribute('aria-selected', String(on));
      channelButton.tabIndex = on ? 0 : -1;
    }
    /* .seg-tabs 的滑块位置靠这个自定义属性，与站内公告 / 屏蔽清单 / 反馈三处同源。 */
    channels.style.setProperty('--seg-index', String([...views.keys()].indexOf(next)));
    paint(); onChange({ content: false });
  }

  function insertSource(entry, { negativeOnly = false, channel, focus = true, at } = {}) {
    if (!entry || isLocked(entry) || entry.channel === 'character-negative') return null;
    if (negativeOnly || entry.channel === 'negative' || channel === 'negative') switchChannel('negative');
    else if (channel === 'positive') switchChannel('positive');
    const target = here(), input = view().input, previousFocus = document.activeElement;
    const body = scrub(session.channel === 'negative' ? entry.negative : planItemPrompt({ ...entry, prompt: entry.prompt ?? entry.tags ?? '', channel: 'positive' }));
    if (!body.trim()) return null;
    panelActive = false;
    const base = scrub(entry.title || entry.name || '词条').replaceAll('#', '').trim() || '词条';
    let name = base, n = 2;
    while (target.folds.has(name)) name = `${base} ${n++}`;
    const characters = structuredClone(entry.characters || entry.characterPrompts || []).map(character => ({ ...character,
      prompt: scrub(character.prompt), negative: scrub(character.negative) }));
    /* 保留选段身份与收入时间，避免每次保存 / 历史恢复重新生成来源元数据。 */
    target.folds.set(name, { ...normalizeRelayEntry(entry), body, title: scrub(entry.title || base),
      rating: entry.rating, level: entry.level, kind: entry.kind, characters,
      ...(Array.isArray(entry.parts) ? { parts: structuredClone(entry.parts) } : {}) });
    if (Number.isInteger(at)) {
      const landing = insertionAt(at);
      input.setSelectionRange(landing, landing);
    }
    input.focus({ preventScroll: true }); atomicSelection();
    const a = input.selectionStart, b = input.selectionEnd, before = input.value.slice(0, a), after = input.value.slice(b);
    const lead = before.trimEnd() && !SEP.test(before.trimEnd().at(-1)) ? ', ' : '';
    const tail = after.trimStart() && !SEP.test(after.trimStart()[0]) ? ', ' : '';
    splice(a, b, `${lead}${ZW}#${name}${ZW}${tail}`, a + lead.length + name.length + 3);
    if (!focus && previousFocus && previousFocus !== input) previousFocus.focus({ preventScroll: true });
    return { name, channel: session.channel };
  }

  document.addEventListener('selectionchange', () => {
    if (document.activeElement !== view().input || view().writing) return;
    if (view().input.selectionStart !== view().input.selectionEnd && !view().selecting) panelActive = true;
    atomicSelection(); paintPanel(currentToken(), view().duplicates);
  });
  /* 撤权时用无敏感名称的占位符投影输入面；提交时还原规范名称。
     重新赋值同时清掉含旧标题的原生历史，防止撤销将标题带回 DOM。 */
  function snapshotSession() {
    const result = { dedupe: session.dedupe };
    for (const channel of ['positive', 'negative']) {
      const value = session[channel], aliases = views.get(channel).aliases;
      let text = value.text;
      for (const range of foldRanges(text).reverse()) {
        const name = aliases.get(range.name);
        if (name) text = text.slice(0, range.start) + `${ZW}#${name}${ZW}` + text.slice(range.end);
      }
      result[channel] = { text, folds: Object.fromEntries([...value.folds].map(([key, fold]) =>
        [aliases.get(key) || key, structuredClone(fold)])) };
    }
    return result;
  }
  function loadPlan(plan, { preserveChannel = false } = {}) {
    const currentChannel = session.channel;
    editingWeightStart = -1;
    commitPendingWeight = null;
    editVersion += 1; expansions.clear();
    session.dedupe = plan?.dedupe !== false;
    for (const channel of ['positive', 'negative']) {
      const value = plan?.[channel] || { text: '', folds: {} }, v = views.get(channel);
      let text = String(value.text || '');
      const entries = value.folds instanceof Map ? [...value.folds] : Object.entries(value.folds || {});
      const folds = new Map(), aliases = new Map();
      for (const [name, fold] of entries) {
        let key = name;
        if (isLocked(fold)) {
          let n = aliases.size + 1;
          do { key = uiMsg('内容已锁定 {0}', n++); } while (entries.some(([existing]) => existing === key) || folds.has(key));
          aliases.set(key, name);
          text = text.split(`${ZW}#${name}${ZW}`).join(`${ZW}#${key}${ZW}`);
        }
        folds.set(key, structuredClone(fold));
      }
      session[channel] = { text, folds }; v.aliases = aliases;
      v.input.value = text; v.fallback = null; v.before = null; v.selecting = false; v.origins = null;
      v.surface.classList.remove('is-composing');
      v.painted = null;
      v.mirror.replaceChildren();
    }
    switchChannel(preserveChannel ? currentChannel : 'positive');
  }
  function foldMatchesEntry(fold, name, entry) {
    if (!fold || !entry || isLocked(fold)) return false;
    const matchKey = value => String(value || '').trim();
    if (matchKey(entry.key) && matchKey(fold.key) === matchKey(entry.key)) return true;
    if (matchKey(entry.relayKey) && matchKey(fold.relayKey) === matchKey(entry.relayKey)) return true;
    if (matchKey(entry.fragmentKey) && matchKey(fold.fragmentKey) === matchKey(entry.fragmentKey)) return true;
    if (matchKey(entry.sourceKey) && matchKey(fold.sourceKey) === matchKey(entry.sourceKey) && !entry.scope && !fold.scope) return true;
    if (matchKey(entry.codexId) && matchKey(entry.entryId)
      && matchKey(fold.codexId) === matchKey(entry.codexId)
      && matchKey(fold.entryId) === matchKey(entry.entryId)
      && (entry.scope || 'entry') === (fold.scope || 'entry')) return true;
    return false;
  }
  function focusSource(entry, { focus = true, channel = session.channel } = {}) {
    if (!entry || isLocked(entry) || !views.has(channel)) return null;
    const { text, folds } = session[channel];
    const hit = tokens(text).find(t => t.fold && foldMatchesEntry(folds.get(t.fold), t.fold, entry));
    if (!hit) return null;
    if (channel !== session.channel) switchChannel(channel);
    selectFold(hit.fold, { focus });
    return { name: hit.fold, channel };
  }
  function getChannelSourceKeys(channel = session.channel) {
    const target = session[channel] || here();
    const { folds } = target, keys = new Set(), entryIds = new Set();
    if (!folds.size) return { keys, entryIds };
    for (const t of getChannelTokens(channel)) {
      if (!t.fold) continue;
      const fold = folds.get(t.fold);
      if (!fold || isLocked(fold)) continue;
      for (const value of [fold.key, fold.relayKey, fold.fragmentKey]) {
        const cleaned = String(value || '').trim();
        if (cleaned) keys.add(cleaned);
      }
      if (fold.sourceKey && (!fold.scope || fold.scope === 'entry')) keys.add(String(fold.sourceKey).trim());
      if (fold.codexId && fold.entryId) entryIds.add(`${fold.codexId}::${fold.entryId}::${fold.scope || 'entry'}`);
    }
    return { keys, entryIds };
  }
  function enableAll() {
    if (commitPendingWeight) commitPendingWeight({ quiet: true, keepSelection: false });
    const { text, folds } = here(), list = tokens(text);
    const disabled = list.filter(t => t.off && !(t.fold && isLocked(folds.get(t.fold))));
    if (!disabled.length) return 0;
    let next = text;
    for (const t of disabled.reverse()) {
      next = next.slice(0, t.start) + t.core.slice(OFF_OPEN.length, -OFF_CLOSE.length) + next.slice(t.end);
    }
    editingWeightStart = -1;
    commitPendingWeight = null;
    panelActive = false;
    splice(0, text.length, next, 0);
    return disabled.length;
  }
  function clearChannel() {
    const channel = session.channel, text = here().text;
    if (!text) return null;
    editingWeightStart = -1;
    commitPendingWeight = null;
    panelActive = false;
    splice(0, text.length, '', 0);
    const version = editVersion;
    return {
      channel,
      undo: () => {
        if (version !== editVersion || channel !== session.channel) return false;
        splice(0, here().text.length, text, text.length);
        return true;
      },
    };
  }
  function refreshAccess() {
    const canonical = snapshotSession();
    const changed = ['positive', 'negative'].some(channel => {
      const v = views.get(channel);
      return [...session[channel].folds].some(([name, fold]) => isLocked(fold) !== v.aliases.has(name));
    });
    if (changed) loadPlan(canonical, { preserveChannel: true });
    else paint();
  }
  // 侧栏创建后马上 loadPlan，避免先为一份不存在的空方案排版。
  if (!deferInitial) switchChannel('positive');
  return { insertSource, splice, switchChannel, getSession: () => session, getSnapshot: snapshotSession, loadPlan, foldSelection,
    enableAll, clearChannel, focusSource, getChannelSourceKeys, getChannelTokens, reorderToken,
    setDedupe(enabled) { session.dedupe = Boolean(enabled); paint(); onChange(); },
    render() { panelSignature = ''; paint(); }, refreshAccess, focus() { view().input.focus(); } };
}
