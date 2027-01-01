import {
  COMMUNITY_CATEGORIES, STATUS_LABELS, FEEDBACK_LABELS, normalizeCommunityCategory,
  FEEDBACK_PROGRESS, FEEDBACK_PROGRESS_STATUSES,
  feedbackDirectory, feedbackProgressStatus, feedbackProgressInfo,
  feedbackProgressBadgeClass, escHtml, escAttr, formatDate, isCatalogItem,
} from './state.js';
import { fetchCommunityAsset, mutateCommunity } from './api.js';
import { reviewImageSource, setReviewImage } from './media.js';
import { readImageParams } from '../community/png-metadata.js';
import { communityImagePrompts } from '../app/community-codex.js';
import { reviewSignals } from './review-signals.js';
import { renderModerationDetail } from './moderation.js';

export function renderCommunityDetail(item) {
  if (!item) {
    return `<div class="detail-empty"><b>选择一条内容</b><span>右侧会显示完整信息、编辑表单和管理动作。</span></div>`;
  }
  const status = item.status || 'pending';
  const images = Array.isArray(item.images) ? item.images.filter(image => image && image.file) : [];
  const rawCoverIndex = Number(item.coverIndex || 0);
  const coverIndex = images.length ? Math.max(0, Math.min(Number.isFinite(rawCoverIndex) ? rawCoverIndex : 0, images.length - 1)) : 0;
  const catalog = isCatalogItem(item);
  const tags = Array.isArray(item.tags) ? item.tags.join(', ') : String(item.tags || '');
  const hasImagePrompts = images.some(image => 'rawTag' in image || 'negative' in image || 'characterPrompts' in image);
  const prompts = images.map(image => communityImagePrompts({ tags: item.prompt, negative: item.negative,
    characterPrompts: item.characterPrompts || [] }, image));
  const promptScope = images.length < 2 ? '' : hasImagePrompts ? '（第 1 张，未单独填写的图共用）' : '（整组共用）';
  const heading = `
    <div class="detail-head">
      <div class="detail-heading">
        <p class="detail-kicker">${catalog ? '正式站公开作品' : '内容检查器'}</p>
        <h2>${escHtml(item.title || '未命名投稿')}</h2>
        <p>${escHtml(STATUS_LABELS[status] || status)} · ${escHtml(formatDate(item.updatedAt || item.createdAt))}</p>
      </div>
      <div class="detail-head-tools">
        <span class="badge ${item.nsfw ? 'red' : 'accent'}">${item.nsfw ? 'NSFW' : 'SFW'}</span>
        ${detailCloseButton()}
      </div>
    </div>
    ${renderImageGallery(images, coverIndex, item.title || '未命名投稿', item.id, catalog)}`;
  if (catalog) {
    return `${heading}
      <form class="editor-form" id="editorForm">
        <label class="check-line"><input type="checkbox" id="editFeatured"${item.featured ? ' checked' : ''}>社区精选（仅预览）</label>
        <small class="field-help">保存后，此作品的精选状态仅在预览广场生效。</small>
      </form>
      <div class="detail-actions" data-detail-actions>
        <div class="editor-state" role="status"><span class="editor-state-dot" aria-hidden="true"></span>有未保存的修改</div>
        <div class="detail-action-buttons"><button type="button" class="primary-btn action-primary" data-action="preview-feature">保存预览精选</button></div>
      </div>`;
  }
  const authorLocked = Boolean(item.anonymizedAt || item.anonymous || item.authorUid);
  const submitterLabel = item.authorUid ? `投稿人（账号 #${item.authorUid} 资料同步）` : '投稿人';
  const authorUrlLabel = item.authorUid ? '创作者主页（账号资料同步）' : '创作者主页';
  return `${heading}
    <div class="review-signals">${reviewSignals(item).map(signal => `<span class="badge ${signal.tone}">${escHtml(signal.text)}</span>`).join('')}</div>
    ${renderModerationDetail(item)}
    ${hasImagePrompts ? `<details class="review-image-prompts"><summary>逐图提示词</summary>${images.map((image, i) =>
      `<p><b>图 ${i+1} · ${escHtml(image.model || '模型未识别')}</b></p><pre>${escHtml([prompts[i].tags, prompts[i].negative && '负面 · ' + prompts[i].negative,
      ...prompts[i].characterPrompts.map(char => [char.label, char.prompt, char.negative && '负面 · ' + char.negative].filter(Boolean).join('\n'))].filter(Boolean).join('\n'))}</pre>`).join('')}</details>` : ''}
    <form class="editor-form" id="editorForm">
      <div class="field-row">
        ${field('标题', 'editTitle', 'input', item.title || '', '不填自动生成')}
        ${field(submitterLabel, 'editSubmitter', 'input', item.submitter || '', '匿名', authorLocked)}
      </div>
      ${field('正向提示词' + promptScope, 'editPrompt', 'textarea-mono', images[0]?.rawTag ?? item.prompt ?? '')}
      ${field(authorUrlLabel, 'editAuthorUrl', 'input', item.authorUrl || '', 'https://', authorLocked)}
      ${field('负面提示词' + promptScope, 'editNegative', 'textarea-mono', images[0]?.negative ?? item.negative ?? '')}
      <div class="field-row">
        <label class="field"><span class="field-label">分类</span>${categorySelect(item.category)}</label>
        ${field('标签（逗号分隔）', 'editTags', 'input', tags)}
      </div>
      ${field('说明', 'editComment', 'textarea', item.comment || '')}
      ${field('管理备注', 'editAdminNote', 'textarea', item.adminNote || '')}
      <label class="check-line"><input type="checkbox" id="editNsfw"${item.nsfw ? ' checked' : ''}>标记为 NSFW</label>
      <label class="check-line"><input type="checkbox" id="editFeatured"${item.featured ? ' checked' : ''}${item.styleOriginal ? ' disabled data-style-locked' : ''}>社区精选</label>
      <label class="check-line"><input type="checkbox" id="editNominate"${item.nominate ? ' checked' : ''}>待入典</label>
    </form>
    ${status === 'pending' ? `<details id="reviewRejectBox" class="review-reject"><summary>给投稿人的退回原因</summary>
      <label class="field">简短原因<select id="reviewRejectReason"><option value="">请选择</option><option>请补全提示词后重投</option><option>请补充作品来源或授权说明</option><option>图片与所填提示词不符</option><option>重复投稿</option></select></label>
      <label class="field">自定义说明（可选）<input id="reviewRejectNote" maxlength="200"></label>
      <button type="button" class="danger-btn" data-action="reject">确认退回</button></details>` : ''}
    <div class="detail-actions" data-detail-actions>
      <div class="editor-state" data-editor-state role="status" aria-live="polite">
        <span class="editor-state-dot" aria-hidden="true"></span>
        <span data-editor-state-text>有未保存的修改</span>
      </div>
      <div class="detail-action-buttons">${communityActions(status, item.styleOriginal)}</div>
    </div>
  `;
}

export function collectCommunityEdits() {
  const edits = { editFirstImagePrompts: true };
  for (const [name, id] of Object.entries({
    title: 'editTitle', submitter: 'editSubmitter', prompt: 'editPrompt', negative: 'editNegative',
    tags: 'editTags', comment: 'editComment', adminNote: 'editAdminNote', authorUrl: 'editAuthorUrl',
  })) {
    const input = document.getElementById(id);
    if (input && !input.disabled && input.value !== input.defaultValue) edits[name] = input.value;
  }
  for (const [name, id] of Object.entries({ featured: 'editFeatured', nominate: 'editNominate', nsfw: 'editNsfw' })) {
    const input = document.getElementById(id);
    if (input && input.checked !== input.defaultChecked) edits[name] = input.checked;
  }
  const category = document.getElementById('editCategory');
  if (category && category.value !== (Array.from(category.options).find(option => option.defaultSelected) || category.options[0])?.value) {
    edits.category = category.value;
  }
  const cover = document.querySelector('input[name="coverIndex"]:checked');
  if (cover && !cover.defaultChecked) edits.coverIndex = Number(cover.value || 0);
  return edits;
}

export function renderFeedbackDetail(item) {
  if (!item) {
    return `<div class="detail-empty"><b>选择一条反馈</b><span>右侧会显示上下文和处理动作。</span></div>`;
  }
  const ctx = item.context || {};
  const entry = ctx.entry || {};
  const page = ctx.page || {};
  const codex = ctx.codex || {};
  const progressStatus = feedbackProgressStatus(item);
  const progress = feedbackProgressInfo(progressStatus);
  const directory = feedbackDirectory(item);
  const updatedAt = [
    item.publicVisibleUpdatedAt,
    item.replyUpdatedAt,
    item.progressStatusUpdatedAt,
    item.statusUpdatedAt,
    item.handledAt,
    item.createdAt,
  ].reduce((latest, value) => Math.max(latest, Number(value) || 0), 0);
  return `
    <div class="detail-head">
      <div class="detail-heading">
        <p class="detail-kicker">反馈详情</p>
        <h2>${escHtml(item.typeLabel || item.type || '反馈')}</h2>
        <p>收到于 ${escHtml(formatDate(item.createdAt))}</p>
      </div>
      <div class="detail-head-tools">
        <span class="badge ${feedbackProgressBadgeClass(progressStatus)}">${escHtml(progress.label)}</span>
        ${detailCloseButton()}
      </div>
    </div>
    <form class="editor-form" id="feedbackEditorForm">
      <div class="field"><label>反馈内容</label><div class="copy-block">${escHtml(item.description || '')}</div></div>
      <div class="field-row">
        <div class="field"><label>联系方式</label><input readonly value="${escAttr(item.contact || '未填写')}"></div>
        <div class="field"><label>法典</label><input readonly value="${escAttr(codex.title || codex.id || '无')}"></div>
      </div>
      <div class="field"><label>词条</label><input readonly value="${escAttr(entry.title || entry.id || '无')}"></div>
      <div class="field"><label>词条目录</label><input readonly value="${escAttr(directory || '无')}"></div>
      <div class="field"><label>页面 URL</label><input readonly value="${escAttr(page.url || '')}"></div>
      <div class="field"><label>完整上下文</label><div class="copy-block">${escHtml(JSON.stringify(ctx, null, 2))}</div></div>
      <section class="feedback-workflow" aria-labelledby="feedbackWorkflowTitle">
        <div class="feedback-workflow-head">
          <div>
            <b id="feedbackWorkflowTitle">反馈者可见进度、回复与公开设置</b>
            <span>开启后主站会展示反馈内容、进度与回复，后台归档自动同步。</span>
          </div>
          <small>最近更新：${escHtml(formatDate(updatedAt))}</small>
        </div>
        <label class="feedback-public-control">
          <input id="feedbackPublicVisible" type="checkbox"${item.publicVisible ? ' checked' : ''} aria-describedby="feedbackPublicHint">
          <span>
            <b>公开到主站「处理进度」</b>
            <small id="feedbackPublicHint">联系方式、页面地址和其他非必要信息始终不会公开。</small>
          </span>
        </label>
        <div class="field-row">
          <div class="field">
            <label for="feedbackProgressSelect">展示进度</label>
            <select id="feedbackProgressSelect" aria-describedby="feedbackProgressHint">
              ${feedbackProgressOptions(progressStatus)}
            </select>
            <small class="field-help" id="feedbackProgressHint">${escHtml(feedbackProgressHint(progressStatus))}</small>
          </div>
          <label class="field feedback-reply-field">
            <span class="field-label">维护者回复</span>
            <textarea id="feedbackReply" maxlength="2000" placeholder="填写处理说明、修复结果，或暂不采纳的具体原因">${escHtml(item.adminReply || '')}</textarea>
          </label>
        </div>
      </section>
    </form>
    <div class="detail-actions" data-detail-actions>
      <div class="editor-state" data-editor-state role="status" aria-live="polite">
        <span class="editor-state-dot" aria-hidden="true"></span>
        <span data-editor-state-text>展示进度、回复或公开设置尚未保存</span>
      </div>
      <div class="detail-action-buttons">
        <button class="soft-btn" type="button" data-copy-feedback="${escAttr(item.id)}">复制上下文</button>
        <button class="primary-btn action-primary" type="button" data-feedback-action="save">保存进度与回复</button>
        <button class="danger-btn danger-quiet" type="button" data-feedback-action="delete">删除反馈</button>
      </div>
    </div>
  `;
}

export function collectFeedbackUpdate() {
  const progressStatus = valueOf('feedbackProgressSelect');
  return {
    progressStatus: FEEDBACK_PROGRESS_STATUSES.includes(progressStatus) ? progressStatus : 'unread',
    adminReply: valueOf('feedbackReply').trim(),
    publicVisible: Boolean(document.getElementById('feedbackPublicVisible')?.checked),
  };
}

function field(label, id, type, value, placeholder = '', disabled = false) {
  if (type === 'textarea' || type === 'textarea-mono') {
    return `<label class="field"><span class="field-label">${escHtml(label)}</span><textarea id="${id}" class="${type === 'textarea-mono' ? 'mono' : ''}" placeholder="${escAttr(placeholder)}">${escHtml(value)}</textarea></label>`;
  }
  return `<label class="field"><span class="field-label">${escHtml(label)}</span><input id="${id}" type="text" value="${escAttr(value)}" placeholder="${escAttr(placeholder)}"${disabled ? ' disabled' : ''}></label>`;
}

function categorySelect(category) {
  const current = normalizeCommunityCategory(Array.isArray(category) ? category[0] : category);
  return `<select id="editCategory">${COMMUNITY_CATEGORIES.map(cat => `<option value="${escAttr(cat)}"${cat === current ? ' selected' : ''}>${escHtml(cat)}</option>`).join('')}</select>`;
}

function communityActions(status, original = false) {
  const save = '<button class="soft-btn" type="button" data-action="update">保存修改</button>';
  if (status === 'pending') {
    const feature = original ? '' : '<button class="soft-btn" type="button" data-quick-review="feature">精选并通过<span class="kb-hint" aria-hidden="true"> · F</span></button>';
    return `<button class="primary-btn action-primary" type="button" data-action="approve">${original ? '通过，仅作返图' : '通过并下一条'}<span class="kb-hint" aria-hidden="true"> · A</span></button><button class="soft-btn" type="button" data-quick-review="nsfw">切换 NSFW<span class="kb-hint" aria-hidden="true"> · N</span></button>${feature}<button class="danger-btn" type="button" data-quick-review="reject">退回<span class="kb-hint" aria-hidden="true"> · R</span></button>${save}<button class="danger-btn danger-quiet" type="button" data-action="delete">删除</button>`;
  }
  if (status === 'approved') {
    return `${save}<button class="soft-btn" type="button" data-action="unpublish">下架</button><button class="danger-btn" type="button" data-action="delete">删除</button>`;
  }
  if (status === 'hidden') {
    return `${save}<button class="primary-btn" type="button" data-action="publish">重新上架</button><button class="danger-btn" type="button" data-action="delete">删除</button>`;
  }
  if (status === 'rejected') {
    return `${save}<button class="primary-btn" type="button" data-action="publish">改为发布</button><button class="danger-btn" type="button" data-action="delete">删除</button>`;
  }
  return `<button class="soft-btn" type="button" data-action="restore">恢复为下架</button><button class="primary-btn" type="button" data-action="publish">重新上架</button><button class="danger-btn" type="button" data-action="purge">永久删除</button>`;
}

function valueOf(id) {
  return document.getElementById(id)?.value || '';
}

function feedbackProgressOptions(current) {
  const groups = [
    ['处理中', ['unread', 'accepted', 'investigating', 'in_progress', 'verifying']],
    ['暂停', ['deferred']],
    ['结案', ['completed', 'declined']],
  ];
  return groups.map(([label, values]) => `
    <optgroup label="${escAttr(label)}">
      ${values.map(value => `<option value="${escAttr(value)}"${value === current ? ' selected' : ''}>${escHtml(FEEDBACK_PROGRESS[value].label)}</option>`).join('')}
    </optgroup>
  `).join('');
}

function feedbackProgressHint(progressStatus) {
  const progress = feedbackProgressInfo(progressStatus);
  return `${progress.description} 保存后归入后台「${FEEDBACK_LABELS[progress.status]}」分组。`;
}

function paramsBadgeText(params) {
  if (!params) return '';
  const source = params.source || '未知来源';
  if (params.tampered) return `原图被改动 · ${source}`;
  const suffix = params.derived === 'inpaint' ? ' · 重绘' : params.derived === 'upscale' ? ' · 放大' : '';
  if (params.verified) return `✦ 参数已验证${suffix} · ${source}${params.via === 'stealth' ? '（隐写）' : ''}`;
  return `✦ 参数待复检${suffix} · ${source}（隐写声明）`;
}

function renderImageGallery(images, coverIndex, title, itemId = '', viewOnly = false) {
  if (!images.length) {
    return `<section class="detail-media is-empty" aria-label="投稿图片"><div class="detail-stage-empty"><span>暂无图片</span></div></section>`;
  }
  const cover = images[coverIndex] || images[0];
  const coverAlt = `${title} · 第 ${coverIndex + 1} 张`;
  const coverFull = cover.original || cover.file;
  return `
    <section class="detail-media${images.length > 1 ? ' has-thumbs' : ''}" aria-label="投稿图片" data-gallery-item="${escAttr(itemId)}">
      <div class="detail-stage">
        <a class="detail-stage-link" data-cover-preview href="${escAttr(coverFull)}" target="_blank" rel="noopener" aria-label="查看原图：${escAttr(coverAlt)}">
          <img data-cover-preview-image ${reviewImageSource(cover.file)} alt="${escAttr(coverAlt)}">
          <span class="stage-open-hint" data-cover-hint>${cover.original ? '查看原图 ↗' : '查看大图 ↗'}</span>
        </a>
        <span class="stage-count"><span data-cover-position>第 ${coverIndex + 1} 张</span> / ${images.length}</span>
        <span class="stage-param-badge" data-params-badge="${Number(cover.index ?? coverIndex)}"${cover.params ? '' : ' hidden'}>${escHtml(paramsBadgeText(cover.params))}</span>
      </div>
      ${images.length > 1 ? `
        <div class="image-strip" role="radiogroup" aria-label="${viewOnly ? '浏览图片' : '选择封面'}">
          ${images.map((image, index) => `
            <label class="image-choice${index === coverIndex ? ' is-cover' : ''}" data-cover-choice data-image-src="${escAttr(image.file)}" data-image-full="${escAttr(image.original || image.file)}" data-image-alt="${escAttr(`${title} · 第 ${index + 1} 张`)}" data-image-index="${index}" data-params-text="${escAttr(paramsBadgeText(image.params))}" data-has-original="${image.original ? '1' : ''}">
              <input type="radio" name="${viewOnly ? 'galleryIndex' : 'coverIndex'}" value="${index}"${index === coverIndex ? ' checked' : ''} aria-label="${viewOnly ? `查看第 ${index + 1} 张` : `设第 ${index + 1} 张为封面`}">
              <span class="image-choice-frame"><img ${reviewImageSource(image.file)} loading="lazy" alt=""><i class="param-mini" data-params-mini="${index}" title="${escAttr(paramsBadgeText(image.params))}"${image.params ? '' : ' hidden'}>✦</i></span>
              <span class="image-choice-caption"><span>第 ${index + 1} 张</span><b>${viewOnly ? '当前' : '封面'}</b></span>
            </label>
          `).join('')}
        </div>` : viewOnly ? '' : '<input type="radio" name="coverIndex" value="0" checked hidden>'}
    </section>`;
}

function detailCloseButton() {
  return `<button class="detail-close-btn" type="button" data-detail-close aria-label="关闭详情" title="关闭详情"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"></path></svg></button>`;
}

/* 封面缩略图即时驱动主预览；数据保存仍由 collectCommunityEdits 统一完成。
   预览图用压缩图（快），链接与"查看原图"指向原图（有则用）。 */
if (typeof document !== 'undefined') {
  document.addEventListener('change', event => {
    const progressSelect = event.target instanceof Element
      ? event.target.closest('#feedbackProgressSelect')
      : null;
    if (progressSelect) {
      const hint = document.getElementById('feedbackProgressHint');
      if (hint) hint.textContent = feedbackProgressHint(progressSelect.value);
      return;
    }
    const input = event.target instanceof Element ? event.target.closest('input[name="coverIndex"], input[name="galleryIndex"]') : null;
    if (!input) return;
    const panel = input.closest('.detail-panel') || document;
    const choice = input.closest('[data-cover-choice]');
    const src = choice?.dataset.imageSrc || '';
    const full = choice?.dataset.imageFull || src;
    const index = Number(choice?.dataset.imageIndex || input.value || 0);
    panel.querySelectorAll('[data-cover-choice]').forEach(node => {
      node.classList.toggle('is-cover', node === choice);
    });
    const preview = panel.querySelector('[data-cover-preview]');
    const image = panel.querySelector('[data-cover-preview-image]');
    const position = panel.querySelector('[data-cover-position]');
    const hint = panel.querySelector('[data-cover-hint]');
    const badge = panel.querySelector('[data-params-badge]');
    const alt = choice?.dataset.imageAlt || '';
    if (full && preview) {
      preview.href = full;
      preview.setAttribute('aria-label', `查看原图：${alt}`);
    }
    if (src && image) {
      image.alt = alt;
      setReviewImage(image, src);
    }
    if (position) position.textContent = `第 ${index + 1} 张`;
    if (hint) hint.textContent = choice?.dataset.hasOriginal ? '查看原图 ↗' : '查看大图 ↗';
    if (badge && choice) {
      const text = choice.dataset.paramsText || '';
      badge.dataset.paramsBadge = String(index);
      badge.hidden = !text;
      badge.textContent = text;
    }
  });
}

/* ---- 隐写声明自动复检 ----
   verified:false 的参数标注来自投稿端浏览器（服务端 CPU 配额解不了全图像素），
   打开详情时在审核端浏览器用同一套识别核心对存储的原图复检，并把结论写回记录：
   检出 → verified:true；未检出 → 移除标注（公开页徽标随之消失）。 */
const paramsChecked = new Set();
let paramsSession = 0;
let paramsRecheckErrorHandler = null;

export function setParamsRecheckErrorHandler(handler) {
  paramsRecheckErrorHandler = typeof handler === 'function' ? handler : null;
}

export function resetParamsRecheckMemo() {
  paramsSession++;
  paramsChecked.clear();
}

export function verifyPendingParams(item, isCurrent = () => true) {
  if (isCatalogItem(item) || !Array.isArray(item?.images)) return;
  const session = paramsSession;
  const memo = JSON.stringify([item.id, item.reviewVersion, item.images.map(image => image?.origKey)]);
  if (paramsChecked.has(memo)) return;
  paramsChecked.add(memo);
  const current = () => session === paramsSession && isCurrent();
  return recheckImageParams(item, current).then(() => {
    if (session === paramsSession) paramsChecked.delete(memo);
  }).catch(error => {
    if (session !== paramsSession) return;
    if (error?.unauthorized) return paramsRecheckErrorHandler?.(error);
    paramsChecked.delete(memo);
    if (error.name !== 'AbortError') console.warn('隐写参数复检失败', error);
  });
}

async function recheckImageParams(item, current) {
  for (const [index, image] of item.images.entries()) {
    if (!image?.params || image.params.verified || image.params.tampered || !image.origKey) continue;
    const { origKey } = image;
    const version = item.reviewVersion;
    const same = () => current() && item.reviewVersion === version && item.images[index]?.origKey === origKey;
    const blob = await fetchCommunityAsset(origKey);
    if (!same()) return;
    const found = await readImageParams(blob, { strict: true }).catch(() => undefined);
    if (!same()) return;
    if (found === undefined) continue; // 未完成，不得清空标注。
    const params = found ? { source: found.source, via: found.via, verified: true, ...(found.derived && { derived: found.derived }) } : null;
    const { item: saved } = await mutateCommunity('params', { id: item.id, imageIndex: index, origKey,
      expectedReviewVersion: version || '', params, model: found?.model, checkpoint: found?.checkpoint });
    if (!same() || !saved.reviewVersion || saved.images?.[index]?.origKey !== origKey) return;
    item.reviewVersion = saved.reviewVersion;
    item.images[index] = saved.images[index];
    item.model = saved.model;
    updateParamsBadgeDom(item.id, index, saved.images[index].params);
  }
}

function updateParamsBadgeDom(itemId, index, params) {
  const gallery = document.querySelector(`[data-gallery-item="${CSS.escape(String(itemId))}"]`);
  if (!gallery) return; // 检查器已切到别的条目
  const text = paramsBadgeText(params);
  const mini = gallery.querySelector(`[data-params-mini="${index}"]`);
  if (mini) {
    mini.hidden = !params;
    mini.title = text;
  }
  const choice = gallery.querySelector(`[data-cover-choice][data-image-index="${index}"]`);
  if (choice) choice.dataset.paramsText = text;
  const badge = gallery.querySelector('[data-params-badge]');
  if (badge && Number(badge.dataset.paramsBadge) === index) {
    badge.hidden = !params;
    badge.textContent = text;
  }
}
