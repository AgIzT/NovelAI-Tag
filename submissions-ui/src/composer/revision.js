import { t as uiText } from '@site/app/ui-language.js';
import { computed } from 'vue';
import { state } from '@site/app/state.js';
import { toast } from '@site/app/feedback.js';
import { parseSubmissionTags } from '@site/community/submission-tags.js';
import { uploadImages } from '@site/community/upload-client.js';
import { newReturnChoice } from '../return-choice.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const rowWords = row => [row.prompt.trim(), row.negative.trim(), row.characterPrompts.map(c =>
  [c.label, c.prompt.trim(), c.negative.trim()]).filter(([, prompt, negative]) => prompt || negative)];
export function promptChanged(item) {
  const prior = item.originalRow || item.detected;
  return !prior || !same(rowWords(item), rowWords({
    prompt: prior.prompt || '', negative: prior.negative || '', characterPrompts: prior.characterPrompts || [],
  }));
}

export function revisionFields(p) {
  const source = p.editing.fields;
  const next = { title: p.shared.title.trim(), category: p.shared.category, tags: parseSubmissionTags(p.tags),
    comment: p.comment.trim(), returnSourceIds: p.returnChoice.ids };
  if (p.editing.canByline) next.anonymous = p.anonymous;
  return Object.fromEntries(Object.entries(next).filter(([name, value]) => !same(value, source[name])));
}

function artworkRow(item) {
  const base = { index: item.originalRow?.index ?? null, prompt: item.prompt, negative: item.negative,
    characterPrompts: item.characterPrompts, model: item.model };
  if (item.originalRow) return base;
  const { detected, upload } = item;
  return { ...base, width: item.width, height: item.height, hash: upload.original.sha256, previewHash: upload.preview.sha256,
    params: detected && { source: detected.source, via: detected.via, derived: detected.derived },
    promptEdited: promptChanged(item), modelEdited: item.model !== (detected?.model || '') };
}

export function createRevision(p, bridge, focus) {
  const { edit } = bridge;
  const hasUploads = computed(() => p.files.some(item => !item.originalRow));
  const dirty = computed(() => Boolean(edit && (Object.keys(revisionFields(p)).length ||
    p.coverIndex !== edit.data.editCover || p.files.length !== edit.data.artworks.length ||
    p.files.some((item, i) => item.originalRow?.index !== i || item.model !== item.originalRow.model || promptChanged(item)))));
  const editNote = computed(() => {
    if (!edit) return '';
    if (edit.data.status !== 'approved') return uiText('保留原投稿记录');
    const review = p.files.some(item => !item.originalRow || promptChanged(item) || item.model !== item.originalRow.model)
      || Object.keys(revisionFields(p)).some(key => ['title', 'comment', 'tags'].includes(key));
    if (review || !dirty.value || edit.data.hasArtworkReview) return uiText('图文修改不会立即公开，更新前仍展示原版');
    return uiText('保存后立即更新');
  });

  function openEdit() {
    const { data } = edit;
    const { title, category, tags, comment, anonymous, returnSourceIds } = data.fields;
    p.opened = true;
    p.zone = data.nsfw ? 'nsfw' : 'sfw';
    p.zoneOpen = data.nsfw;
    p.shared = { title, category };
    p.tags = tags.join(', ');
    p.comment = comment;
    p.anonymous = anonymous;
    p.returnChoice = newReturnChoice(returnSourceIds);
    p.coverIndex = data.editCover;
    p.activeIndex = p.coverIndex;
    p.groupKey = crypto.randomUUID();
    p.files = data.artworks.map(image => ({
      ...image, title, category, originalRow: image, requestKey: crypto.randomUUID(),
      characterPrompts: structuredClone(image.characterPrompts), modelUnspecified: !image.model,
    }));
    void focus('[data-close-submit]');
  }

  function editAllowed() {
    return edit.current() && edit.canPreview() && (!edit.data.nsfw || state.allowNsfw);
  }
  async function saveEdit() {
    if (!editAllowed()) { p.error = uiText('投稿状态或账号变了，这次修改没有保存。'); return; }
    if (!dirty.value) { p.error = uiText('还没有修改内容'); return; }
    const files = p.files.filter(item => !item.originalRow);
    const fields = revisionFields(p);
    const payload = { fields, artworks: p.files.map(artworkRow), coverIndex: p.coverIndex, editVersion: edit.data.editVersion };
    const generation = p.generation;
    p.busy = true;
    try {
      if (files.length) {
        const beforeSend = () => {
          if (!p.opened || generation !== p.generation || !editAllowed() || !p.consent) {
            throw new Error(uiText('投稿状态、账号或分区变了，这次修改没有保存。'));
          }
        };
        payload.uploadKey = p.groupKey;
        payload.consent = p.consent;
        await uploadImages(files, { editing: true, beforeSend, requestKey: p.groupKey, expectedUserId: p.account.user?.id || '', retryLabel: p.actionLabel,
          onProgress: (n, total) => { p.busyNote = (uiText('上传') + ' ') + n + '/' + total; } });
        beforeSend();
      }
      p.busyNote = uiText('正在保存…');
      const result = await edit.save(payload);
      if (generation !== p.generation) return;
      p.saved = true;
      p.busy = false;
      bridge.close();
      toast(edit.data.status === 'rejected' ? uiText('已重新提交') : result.amendment?.state === 'pending'
        ? uiText('修改已提交，更新前仍展示原版') : uiText('已保存修改'));
    } catch (error) {
      if (error.code === 'NSFW_CLOSED') p.consent = false;
      p.error = error.message || uiText('暂时无法保存，请重试');
    } finally {
      p.busy = false;
      p.busyNote = '';
      if (p.opened && !edit.current()) bridge.close();
    }
  }

  function moveImage(offset) {
    const from = p.activeIndex, to = from + offset;
    if (p.fixed || p.parsing || !p.files[to]) return;
    const cover = p.files[p.coverIndex];
    const [item] = p.files.splice(from, 1);
    p.files.splice(to, 0, item);
    p.activeIndex = to;
    p.coverIndex = p.files.indexOf(cover);
  }
  return { hasUploads, dirty, editNote, openEdit, saveEdit, editAllowed, moveImage };
}
