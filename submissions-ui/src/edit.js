import { t as uiText } from '../../site/assets/app/ui-language.js';
// 待审稿可编辑提示词。公开稿即时字段直接生效，文字改动只送审差异。
import { fieldNames } from './model.js';

const TEXT_FIELDS = ['title', 'tags', 'comment'];
const INSTANT_FIELDS = ['category', 'coverIndex', 'anonymous', 'returnSourceIds'];
const FULL_FIELDS = [...TEXT_FIELDS, ...INSTANT_FIELDS, 'prompt', 'negative'];
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function splitTags(raw) {
  const out = [];
  for (const part of String(raw || '').split(/[,，]/)) {
    const tag = part.trim().replace(/\s+/g, ' ').slice(0, 30);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

// 和服务器的规整一致：标题留空按分类自动命名，话题标签去重。
function normalizeDraft(draft) {
  const autoTitle = draft.category.endsWith('分享') ? draft.category : draft.category + uiText('分享');
  return {
    title: draft.title.trim().replace(/\s+/g, ' ') || autoTitle,
    tags: splitTags(draft.tags),
    comment: draft.comment.trim(),
    category: draft.category,
    coverIndex: draft.coverIndex,
    anonymous: draft.anonymous,
    prompt: draft.prompt.trim(),
    negative: draft.negative.trim(),
    returnSourceIds: draft.returnSourceIds || [],
  };
}

export function draftFrom(data) {
  return {
    title: data.fields.title || '',
    tags: (data.fields.tags || []).join(', '),
    comment: data.fields.comment || '',
    category: data.fields.category,
    coverIndex: data.fields.coverIndex,
    anonymous: data.fields.anonymous,
    prompt: data.prompt || '',
    negative: data.negative || '',
    returnSourceIds: [...(data.fields.returnSourceIds || [])],
  };
}

function editChanges(editing) {
  const { data } = editing;
  const now = normalizeDraft(editing.draft), start = normalizeDraft(editing.start);
  const keys = (data.scope === 'full' ? FULL_FIELDS : [...TEXT_FIELDS, ...INSTANT_FIELDS])
    .filter(key => key !== 'anonymous' || data.canByline);
  const fromStart = keys.filter(key => !sameValue(now[key], start[key]));
  const textDiff = data.published ? TEXT_FIELDS.filter(key => !sameValue(now[key], data.published[key])) : [];
  return {
    now, fromStart, textDiff,
    instant: INSTANT_FIELDS.filter(key => fromStart.includes(key)),
    textEdited: TEXT_FIELDS.some(key => fromStart.includes(key)),
  };
}

// 抽屉底栏提示：未改时说明生效范围，改动后实时指出哪些即时生效、哪些进入审核。
function editNote(editing, changes, amendment) {
  if (editing.data.scope !== 'amend') return { text: uiText('保留原投稿记录'), review: false };
  if (!changes.fromStart.length) {
    const instant = INSTANT_FIELDS.filter(key => (key !== 'coverIndex' || editing.data.images.length > 1) && (key !== 'anonymous' || editing.data.canByline));
    return { text: fieldNames(instant) + uiText('保存后立即生效。') + fieldNames(TEXT_FIELDS) + uiText('更新前仍展示原版。'), review: false };
  }
  const parts = [];
  if (changes.instant.length) parts.push(fieldNames(changes.instant) + uiText('保存后立即生效'));
  if (changes.textEdited && changes.textDiff.length) parts.push(fieldNames(changes.textDiff) + uiText('更新前仍展示原版'));
  else if (changes.textEdited && amendment) parts.push(uiText('文字改回原版，保存后') + (amendment.state === 'pending' ? uiText('撤销待更新的修改') : uiText('清除未通过的修改')));
  return { text: parts.length ? parts.join('；') + '。' : '', review: changes.textEdited && changes.textDiff.length > 0 };
}

// 发给服务器的只有改过的那几项。
export function editPayload(editing, changes) {
  const out = {};
  for (const key of changes.fromStart) {
    if (key === 'title') out.title = editing.draft.title.trim();
    else if (key === 'prompt' || key === 'negative') out[key] = editing.draft[key];
    else out[key] = changes.now[key];
  }
  return out;
}

function editErrors(editing, changes) {
  const { limits, scope } = editing.data;
  return {
    tags: changes.now.tags.length > limits.tags ? (uiText('话题标签最多') + ' ') + limits.tags + (' ' + uiText('个')) : '',
    prompt: scope === 'full' && !changes.now.prompt ? uiText('正向提示词不能为空') : '',
  };
}

export function assessEdit(editing, amendment) {
  const changes = editChanges(editing);
  const errors = editErrors(editing, changes);
  const note = editNote(editing, changes, amendment);
  const valid = changes.fromStart.length > 0 && !Object.values(errors).some(Boolean);
  const amending = editing.data.scope === 'amend' && changes.textEdited;
  const success = amending && changes.textDiff.length ? uiText('修改已提交，更新前仍展示原版')
    : amending && amendment?.state === 'pending' ? uiText('已撤销修改') : uiText('已保存修改');
  return { changes, errors, note, valid, success };
}
