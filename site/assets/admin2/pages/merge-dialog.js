// 合并为套图对话框（从「已公开」勾选几篇进来）：按投稿时间排出全部图片、点一张做封面，
// 标题、分类、标签、说明预填封面所在那篇，并排列出各张图的生成参数，和第 1 张不同的标红。
// 后端在 functions/_community-merge.js；拦截原因由后端给，这里照列、确认按钮置灰。

import { S, CATS, catOf, putItems } from '../state.js';
import { $, esc, day, toast } from '../ui.js';
import { v2, v2Post, fetchAsset } from '../api.js';
import { pendingSaves } from '../queue.js';
import { ph, hydrateImages } from '../media.js';
import { bus } from '../bus.js';
import { readPngTextChunks } from '../../community/params-core.js';

const M = { active: false, ids: [], loading: false, busy: false, error: '', data: null, cover: null, fields: {}, touched: new Set(),
  settings: new Map() };
let onDone = () => {};

const dlg = () => $('#dlg');

// 全部图片按合并后的顺序：[{ member, index, image, prompts }]
function images() {
  return (M.data?.members || []).flatMap(member => member.images.map((image, index) => ({
    member, index, image, prompts: member.effectiveImages?.[index] || {},
  })));
}

function defaultsFrom(member) {
  return { title: member.title || '', category: catOf(member), tags: (member.tags || []).join(', '), comment: member.comment || '' };
}

export function open(ids, done = () => {}) {
  if (pendingSaves()) { toast('还有改动在保存，等保存完再合并'); return; }
  Object.assign(M, { active: true, ids: [...ids], loading: true, busy: false, error: '', data: null, cover: null, fields: {},
    touched: new Set(), settings: new Map() });
  onDone = done;
  render();
  dlg().className = 'merge';
  dlg().showModal();
  dlg().addEventListener('close', () => { M.active = false; }, { once: true });
  load();
}

async function load() {
  try {
    M.data = await v2('merge-preview', { ids: M.ids.join(',') });
    putItems(M.data.members.map(({ effectiveImages: _prompts, ...item }) => item));
    const first = M.data.members[0];
    M.cover = { id: first.id, index: first.coverIndex || 0 };
    M.fields = defaultsFrom(first);
    readSettings();
  } catch (error) {
    M.error = error.message;
  }
  M.loading = false;
  render();
}

/* ---- 生成参数：从原图的 PNG 文字块读 Comment（隐写参数不在这里读，显示「读不到」） ---- */

function pickSettings(comment) {
  const value = key => (comment[key] == null ? '' : String(comment[key]));
  return { size: comment.width && comment.height ? `${comment.width}×${comment.height}` : '', sampler: value('sampler'),
    steps: value('steps'), scale: value('scale'), rescale: value('cfg_rescale') };
}

async function readSettings() {
  for (const { image } of images()) {
    if (!image.origKey || M.settings.has(image.origKey)) continue;
    M.settings.set(image.origKey, 'loading');
    fetchAsset(image.origKey)
      .then(blob => blob.arrayBuffer())
      .then(buffer => readPngTextChunks(buffer))
      .then(chunks => {
        const comment = chunks.find(chunk => chunk.keyword === 'Comment')?.text;
        let parsed = null;
        try { parsed = comment ? JSON.parse(comment) : null; } catch { parsed = null; }
        M.settings.set(image.origKey, parsed && typeof parsed === 'object' ? pickSettings(parsed) : 'none');
      })
      .catch(() => M.settings.set(image.origKey, 'none'))
      .finally(() => { if (M.active) render(); });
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

/* ---- 渲染 ---- */

function paramsTable(list) {
  const base = list[0];
  const baseSettings = M.settings.get(base?.image.origKey);
  const baseArtists = artists(base?.prompts.rawTag);
  const cell = (value, same) => `<td${same ? '' : ' class="diff"'}>${esc(value || '—')}</td>`;
  const rows = list.map((item, n) => {
    const settings = M.settings.get(item.image.origKey);
    const ready = settings && typeof settings === 'object';
    const baseReady = baseSettings && typeof baseSettings === 'object';
    const read = key => (ready ? settings[key] : settings === 'loading' ? '读取中' : '读不到');
    const same = key => n === 0 || !ready || !baseReady || settings[key] === baseSettings[key];
    const negSame = n === 0 || item.prompts.negative === base.prompts.negative;
    return `<tr><td>${n + 1}</td><td class="clip">${esc(item.member.title)}</td>
      ${cell(read('size'), same('size'))}${cell(read('sampler'), same('sampler'))}${cell(read('steps'), same('steps'))}
      ${cell(read('scale'), same('scale'))}${cell(read('rescale'), same('rescale'))}
      ${cell(n === 0 ? '基准' : negSame ? '相同' : '不同', negSame)}
      <td>${n === 0 ? '基准' : esc(overlap(baseArtists, artists(item.prompts.rawTag)) || '—')}</td></tr>`;
  }).join('');
  return `<div class="merge-params-wrap"><table class="tbl merge-params"><thead><tr><th>张</th><th>来自</th><th>尺寸</th><th>采样器</th><th>步数</th><th>CFG</th><th>rescale</th>
    <th>负面词</th><th>画师重合</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="muted" style="font-size:12px;margin:6px 0 0">和第 1 张不同的标红。画师重合按 artist: 开头的词算，写成「相同个数 / 两张合计个数」。</p>`;
}

function render() {
  if (!M.active) return;
  let body = '';
  let ready = false;
  if (M.loading) body = '<div class="empty" style="padding:20px" role="status">正在读取…</div>';
  else if (!M.data) body = `<p role="alert" style="color:var(--danger-text)">没有读出来：${esc(M.error)}</p>`;
  else {
    const list = images();
    const target = M.data.members[0];
    const problems = M.data.problems || [];
    ready = !problems.length && !M.busy;
    const field = (key, label) => `<label class="field">${label}<input class="input" data-merge="${key}" value="${esc(M.fields[key])}"></label>`;
    body = `${problems.length ? `<div class="note red" role="alert"><b>不能合并</b><ul>${problems.map(text => `<li>${esc(text)}</li>`).join('')}</ul></div>` : ''}
      <div class="confirm-sum" style="margin-top:${problems.length ? 10 : 0}px">${M.data.members.length} 篇、${list.length} 张合成一张套图，留下最早的「${esc(target.title)}」（${day(target.createdAt)}）。
        喜欢现在共 ${M.data.likes.total} 个，同一台设备只算一个，合并后 ${M.data.likes.merged} 个。</div>
      <h3 class="merge-h">封面</h3>
      <div class="merge-strip">${list.map((item, n) => {
        const on = M.cover?.id === item.member.id && M.cover.index === item.index;
        return `<button type="button" class="${on ? 'on' : ''}" data-merge-cover="${esc(item.member.id)}:${item.index}" aria-pressed="${on}"
          aria-label="第 ${n + 1} 张，来自「${esc(item.member.title)}」">${ph(item.image)}<small>${n + 1} · ${esc(item.member.title)}</small></button>`;
      }).join('')}</div>
      <div class="form-grid" style="margin-top:12px">
        <label class="field full">标题<input class="input" data-merge="title" maxlength="60" value="${esc(M.fields.title)}"></label>
        <label class="field">分类<select class="select" data-merge="category">${CATS.map(cat => `<option ${cat === M.fields.category ? 'selected' : ''}>${esc(cat)}</option>`).join('')}</select></label>
        ${field('tags', '标签（逗号分隔）')}
        <label class="field full">作品说明<textarea class="textarea" data-merge="comment">${esc(M.fields.comment)}</textarea></label>
      </div>
      <p class="muted" style="font-size:12px;margin:6px 0 0">标题、分类、标签、说明默认取封面所在那篇。</p>
      <h3 class="merge-h">各张参数</h3>${paramsTable(list)}
      <p class="muted" style="font-size:13px;margin:12px 0 0">另外几篇移到「已删除」并标「已合并」，作者在「我的投稿」里看到已合并；旧链接和收藏跳到这张套图。
        要撤销，在套图详情里点「拆回」。</p>
      ${M.error ? `<p role="alert" style="color:var(--danger-text);margin:8px 0 0">${esc(M.error)}</p>` : ''}`;
  }
  dlg().innerHTML = `<div class="dlg-head"><h2>合并为套图</h2><button class="btn sm ghost" data-act="dlg-close" aria-label="关闭">关闭</button></div>
    <div class="dlg-body">${body}</div>
    <div class="dlg-foot"><button class="btn" data-act="dlg-close">取消</button>
      <button class="btn primary" data-act="merge-confirm" ${ready ? '' : 'disabled'}>${M.busy ? '正在合并…' : '确认合并'}</button></div>`;
  hydrateImages(dlg());
}

async function confirmMerge() {
  if (!M.data || M.busy) return;
  M.busy = true;
  M.error = '';
  render();
  const tags = M.fields.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean);
  try {
    const data = await v2Post('merge', { ids: M.data.members.map(member => member.id), cover: M.cover,
      title: M.fields.title, category: [M.fields.category], comment: M.fields.comment, tags });
    putItems(data.items);
    dlg().close();
    toast(`已合并为套图「${data.item.title}」`);
    onDone(data);
    bus.refreshOverview();
    bus.go(S.page); // 重取当前列表：被并掉的几篇离开「已公开」
  } catch (error) {
    M.busy = false;
    M.error = error.data?.problems?.length ? error.data.problems.join('；') : `没有合并：${error.message}`;
    render();
  }
}

export function click(event) {
  if (!M.active || !event.target.closest('#dlg')) return false;
  const t = event.target.closest('[data-merge-cover],[data-act]');
  if (!t) return false;
  if (t.dataset.mergeCover) {
    const [id, index] = t.dataset.mergeCover.split(':');
    const member = M.data.members.find(one => one.id === id);
    if (!member) return true;
    M.cover = { id, index: Number(index) };
    const next = defaultsFrom(member);
    for (const key of Object.keys(next)) if (!M.touched.has(key)) M.fields[key] = next[key];
    render();
    return true;
  }
  if (t.dataset.act === 'merge-confirm') { confirmMerge(); return true; }
  return false;
}

function edit(event) {
  if (!M.active) return false;
  const key = event.target.dataset?.merge;
  if (!key) return false;
  M.fields[key] = event.target.value;
  M.touched.add(key);
  return true;
}

export const change = edit;
export const input = edit;
