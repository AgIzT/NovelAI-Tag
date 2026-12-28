import { t as uiText, uiMsg } from '../app/ui-language.js';
import { escHtml } from './utils.js';
import { suggestCategory } from './compose-core.js';
import { LIMITS, LOCAL_UNKNOWN, MODEL_GROUPS, modelChoiceLabel } from './constants.js';
import { AVATAR_PRESETS, avatarInitial, findAvatarPreset } from '../app/account-profile.js';

const DEFAULT_AVATAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';

// 投稿表单的署名头像。我的投稿由 Vue 组件 Avatar.vue 使用相同的资料工具渲染。
export function bylineAvatarHtml(user, anonymous) {
  if (!user || anonymous) {
    return `<span class="acct-avatar is-default is-sm" aria-hidden="true">${DEFAULT_AVATAR_ICON}</span>`;
  }
  const avatar = user.avatar || null;
  const initial = avatarInitial(user.displayName, user.uid, user.emailMasked);
  if (avatar?.kind === 'image' && avatar.src) {
    return `<span class="acct-avatar is-image is-sm" aria-hidden="true"><img src="${escHtml(avatar.src)}" alt=""></span>`;
  }
  if (avatar?.kind === 'preset') {
    const preset = findAvatarPreset(avatar.preset) || AVATAR_PRESETS[0];
    return `<span class="acct-avatar is-preset is-sm" style="--av-bg:${preset.bg};--av-fg:${preset.fg}" aria-hidden="true">${escHtml(initial)}</span>`;
  }
  if (user.displayName) {
    return `<span class="acct-avatar is-monogram is-sm" aria-hidden="true">${escHtml(initial)}</span>`;
  }
  return `<span class="acct-avatar is-default is-sm" aria-hidden="true">${DEFAULT_AVATAR_ICON}</span>`;
}

const channels = {get text() { return uiText('PNG 文本块'); }, exif:'EXIF', get stealth() { return uiText('隐写'); }};
const derivedLabels = {get inpaint() { return uiText('重绘'); }, get upscale() { return uiText('放大'); }};
const evidence = { get 画风() { return uiText('纯画师串'); }, get 构图动作() { return uiText('镜头或动作词'); }, get 服装穿搭() { return uiText('服装词'); }, get 场景氛围() { return uiText('环境词'); } };
const categoryGuide = {
  get 整图分享() { return uiText('完整成图、角色人设、同人或趣图'); },
  get 画风() { return uiText('画师串、渲染质感与画面特效'); },
  get 构图动作() { return uiText('镜头视角、景别、海报分格与人物动作'); },
  get 场景氛围() { return uiText('背景环境、建筑风景与光影氛围'); },
  get 服装穿搭() { return uiText('服装款式、穿搭组合与饰品细节'); },
};

export { loadDialogStyles } from './dialog-shared.js';

// 触屏没有拖放，空投稿框只说「点此选择」。
export function pickImageLabel() {
  return globalThis.matchMedia?.('(pointer:coarse)').matches ? uiText('点此选择成品图') : uiText('拖入成品图，或点此选图');
}

export function sourceLabel(meta) {
  if (!meta) return uiText('未读到参数 · 手动填写');
  const source = meta.model || meta.source || uiText('原图');
  const detail = meta.checkpoint || (meta.model === LOCAL_UNKNOWN ? meta.source : '');
  return [source, detail, channels[meta.via], derivedLabels[meta.derived]].filter(Boolean).join(' · ');
}

// 「所用模型」下拉的选项，第一项是不填。
export function modelOptions(selected = '', empty = uiText('不填')) {
  const option = (value, label) => '<option value="' + escHtml(value) + '"' + (value === selected ? ' selected' : '') + '>' + escHtml(label) + '</option>';
  return option('', empty) + MODEL_GROUPS.map(group => '<optgroup label="' + escHtml(group.label) + '">' +
    group.models.map(model => option(model, modelChoiceLabel(model))).join('') + '</optgroup>').join('');
}

export function categoryReason(item, category) {
  const suggested = suggestCategory(item.prompt, item.characterPrompts);
  const guide = categoryGuide[category] || '';
  if (category !== suggested) return guide || uiMsg('当前已选「{0}」', uiText(category));
  return evidence[suggested] ? uiMsg('按{0}推荐', evidence[suggested]) + (guide ? ' · ' + guide : '') : guide;
}

export function roleName(char, index) {
  return String(char.label || 'char' + (index + 1)).replace(/^char(\d+)$/i, uiText('角色 $1'));
}

export function characterEditor(characters, disabled = '') {
  if (!characters?.length) return '';
  const cards = characters.map((char, index) => {
    const label = escHtml(roleName(char, index));
    const hasNeg = Boolean(String(char.negative || '').trim());
    const openNeg = hasNeg && !String(char.prompt || '').trim();
    const promptField = '<textarea rows="3" class="compose-char-prompt sleek-scroll" aria-label="' + label +
      ' ' + uiText('正向') + '" data-char-index="' + index + '" data-char-field="prompt" maxlength="' + LIMITS.prompt + '"' +
      disabled + '>' + escHtml(char.prompt) + '</textarea>';
    const negField = '<textarea rows="2" class="compose-char-neg sleek-scroll" aria-label="' + label +
      ' ' + uiText('负面') + '" data-char-index="' + index + '" data-char-field="negative" maxlength="' + LIMITS.negative +
      '" placeholder="' + uiMsg('可选：{0} 负面词', label) + '"' + disabled + (openNeg ? '' : ' hidden') + '>' +
      escHtml(char.negative) + '</textarea>';
    const negLabel = hasNeg ? uiText('负面 · 已填') : uiText('＋ 负面');
    return '<section class="compose-char"><div class="compose-char-head"><b class="compose-char-label">' + label +
      '</b><button type="button" class="compose-char-neg-toggle" data-char-neg-toggle aria-expanded="' +
      String(openNeg) + '">' + negLabel + '</button></div>' + promptField + negField + '</section>';
  }).join('');
  return ('<div class="compose-field-head"><b>' + uiText('角色提示词') + '</b><span class="compose-signal">') + characters.length +
    (' ' + uiText('组角色') + '</span></div><div class="compose-char-grid" data-count="') + characters.length + '">' + cards + '</div>';
}
