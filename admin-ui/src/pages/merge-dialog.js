// 预检返回的顺序就是合并顺序。封面只决定默认文案，不改变保留的 ID 和图片顺序。
import { computed, ref } from 'vue';
import { S, catOf, putItems } from '../state.js';
import { toast } from '../ui.js';
import { v2, v2Post, fetchAssetHead } from '../api.js';
import { markWrite, pendingSaves } from '../queue.js';
import { bus } from '../bus.js';
import { readPngTextChunks } from '@site/community/params-core.js';
import { SUBMISSION_LIMITS } from '@site/community/submission-limits.js';

// 一次最多合几篇，也是合并后的图数上限，和投稿、后端预检用同一个数。图数由后端预检拦。
export const MERGE_LIMIT = SUBMISSION_LIMITS.imageCount;
// 生成参数写在 PNG 像素数据前面，读这么多就够。
const SETTINGS_BYTES = 1024 * 1024;
export const merge = ref(null);
let request;

export const images = computed(() => (merge.value?.data?.members || []).flatMap(member =>
  member.images.map((image, index) => ({ member, index, image, prompts: member.effectiveImages?.[index] || {} }))));

function defaultsFrom(member) {
  return { title: member.title || '', category: catOf(member), tags: (member.tags || []).join(', '), comment: member.comment || '' };
}

export function close() {
  request?.abort();
  request = null;
  merge.value = null;
}

export async function open(ids) {
  if (ids.length < 2 || ids.length > MERGE_LIMIT || merge.value?.busy) return;
  if (pendingSaves()) return toast('还有改动在保存，等保存完再合并');
  close();
  request = new AbortController();
  const { signal } = request;
  merge.value = { ids, loading: true, busy: false, error: '', data: null, cover: null, fields: {},
    touched: new Set(), settings: new Map() };
  const form = merge.value;
  try {
    const data = await v2('merge-preview', { ids: ids.join(',') }, { signal });
    if (signal.aborted) return;
    form.data = data;
    const first = data.members[0];
    chooseCover(first, first.coverIndex || 0);
    for (const { image } of images.value) {
      const key = image.origKey;
      if (key && !form.settings.has(key)) readSettings(form.settings, key, signal);
    }
  } catch (error) {
    if (!signal.aborted) form.error = '没有读出来：' + error.message;
  } finally {
    form.loading = false;
  }
}

export function chooseCover(member, index) {
  const form = merge.value;
  form.cover = { id: member.id, index };
  for (const [key, value] of Object.entries(defaultsFrom(member))) {
    if (!form.touched.has(key)) form.fields[key] = value;
  }
}

/* ---- 生成参数：从原图的 PNG 文字块读 Comment（隐写参数不在这里读，显示「读不到」） ---- */

function pickSettings(comment) {
  const value = key => (comment[key] == null ? '' : String(comment[key]));
  return { size: comment.width && comment.height ? `${comment.width}×${comment.height}` : '', sampler: value('sampler'),
    steps: value('steps'), scale: value('scale'), rescale: value('cfg_rescale') };
}

async function readSettings(settings, key, signal) {
  settings.set(key, 'loading');
  try {
    const chunks = await readPngTextChunks(await fetchAssetHead(key, SETTINGS_BYTES, signal));
    const text = chunks.find(chunk => chunk.keyword === 'Comment')?.text;
    const parsed = text ? JSON.parse(text) : null;
    settings.set(key, parsed && typeof parsed === 'object' ? pickSettings(parsed) : null);
  } catch {
    if (!signal.aborted) settings.set(key, null);
  }
}

/* ---- 画师串重合：只认 artist: 开头的词 ---- */

function artists(prompt) {
  const out = new Set();
  for (const match of String(prompt || '').matchAll(/artist:\s*([^,:\n{}[\]()]+)/gi)) {
    const name = match[1].trim().toLowerCase().replace(/[\s_]+/g, ' ');
    if (name) out.add(name);
  }
  return out;
}

function overlap(a, b) {
  if (!a.size && !b.size) return '';
  const shared = [...a].filter(name => b.has(name)).length;
  return `${shared} / ${new Set([...a, ...b]).size}`;
}

export const columns = { size: '尺寸', sampler: '采样器', steps: '步数', scale: 'CFG', rescale: 'rescale' };
export const comparison = computed(() => {
  const [base] = images.value;
  if (!base) return [];
  const settings = merge.value.settings;
  const first = settings.get(base.image.origKey);
  const baseArtists = artists(base.prompts.rawTag);
  return images.value.map(({ member, image, prompts, index }, n) => {
    const current = settings.get(image.origKey);
    const comparable = first && current && first !== 'loading' && current !== 'loading';
    const cells = Object.keys(columns).map(key => ({
      text: current === 'loading' ? '读取中' : current ? current[key] || '—' : '读不到',
      diff: comparable && current[key] !== first[key],
    }));
    const diff = prompts.negative !== base.prompts.negative;
    cells.push({ text: n === 0 ? '基准' : diff ? '不同' : '相同', diff });
    return { id: member.id + ':' + index, title: member.title, cells,
      overlap: n === 0 ? '基准' : overlap(baseArtists, artists(prompts.rawTag)) || '—' };
  });
});

export async function confirmMerge() {
  const form = merge.value;
  if (!form?.data || form.busy || form.data.problems?.length || !form.fields.title.trim()) return;
  if (pendingSaves()) { form.error = '还有改动在保存，等保存完再合并'; return; }
  form.busy = true;
  form.error = '';
  const { fields, cover, data } = form;
  const tags = fields.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean);
  try {
    const result = await v2Post('merge', { ids: data.members.map(member => member.id), cover,
      title: fields.title, category: [fields.category], comment: fields.comment, tags });
    markWrite(form.ids);
    putItems(result.items);
    bus.refreshOverview();
    if (merge.value !== form) return;
    close();
    S.selected.clear();
    toast('已合并为套图「' + result.item.title + '」');
    bus.go('review');
  } catch (error) {
    form.error = error.data?.problems?.length ? error.data.problems.join('；') : '没有合并：' + error.message;
  } finally {
    form.busy = false;
  }
}
