import {
  $, state, COMMUNITY_CATEGORIES, COMMUNITY_STATUSES, STATUS_LABELS, FEEDBACK_LABELS,
  BATCH_ACTIONS_BY_STATUS, escHtml, escAttr, formatDate, currentItems, selectedItem,
  selectedFeedback, currentFeedbackItems, selectionCounts, pluralCount, feedbackDirectory,
  feedbackProgressStatus, feedbackProgressInfo, feedbackProgressBadgeClass, isCatalogItem, batchItems,
  normalizeCommunityCategory,
} from './state.js';
import { renderCommunityDetail, renderFeedbackDetail, verifyPendingParams } from './editor.js';
import { clearProtectedImages, loadProtectedImages, reviewImageSource } from './media.js';
import { reviewSignals } from './review-signals.js';
import { moderationLabel, moderationReasonLine, moderationFilterOptions } from './moderation.js';

export function renderAll() {
  renderHeader();
  renderNav();
  renderDashboard();
  renderToolbar();
  renderList();
  renderDetail();
}

export function renderHeader() {
  const titles = {
    dashboard: ['Dashboard', '总览'],
    content: ['Content', '投稿内容'],
    feedback: ['Feedback', '反馈处理'],
  };
  const [kicker, title] = titles[state.view] || titles.dashboard;
  $('#viewKicker').textContent = kicker;
  $('#viewTitle').textContent = title;
  const meta = $('#viewMeta');
  $('#globalSearch').placeholder = state.view === 'feedback' ? '搜索反馈（仅筛选本页）' : '搜索标题、提示词、标签或投稿人';
  const dirty = state.dirty ? ' · 有未保存修改' : '';
  if (state.view === 'dashboard') meta.textContent = state.stats ? `更新于 ${formatDate(state.stats.generatedAt)}` : '';
  else if (state.view === 'feedback') meta.textContent = `${FEEDBACK_LABELS[state.feedbackStatus]} · 本页 ${currentFeedbackItems().length} / ${state.feedbackItems.length} 条 · 共 ${state.feedbackPage.total} 条${dirty}`;
  else meta.textContent = `${STATUS_LABELS[state.status]} · ${currentItems().length} / ${state.items.length} 条${dirty}`;
}

export function renderNav() {
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('on', btn.dataset.view === state.view);
  });
  const counts = state.stats && state.stats.counts || {};
  $('#navDashCount').textContent = pluralCount(state.stats && state.stats.total);
  $('#navPendingCount').textContent = pluralCount(counts.pending);
  $('#navFeedbackCount').textContent = state.view === 'feedback' ? pluralCount(state.feedbackPage.total) : '-';
}

export function renderDashboard() {
  const panel = $('#dashboardPanel');
  panel.hidden = state.view !== 'dashboard';
  if (state.view !== 'dashboard') {
    panel.innerHTML = '';
    return;
  }
  const stats = state.stats || { counts: {}, categories: {}, nsfw: 0, images: 0, total: 0 };
  const counts = stats.counts || {};
  const cats = stats.categories || {};
  const maxCat = Math.max(1, ...Object.values(cats).map(Number));
  panel.innerHTML = `
    <div class="stat-grid">
      ${statCard('全部内容', stats.total)}
      ${statCard('待审', counts.pending)}
      ${state.previewCatalog ? `<button type="button" class="stat-card published-shortcut" data-open-published><span>已发布</span><b>${pluralCount(counts.approved)}</b><span>管理预览精选 →</span></button>` : statCard('已发布', counts.approved)}
      ${statCard('已下架', counts.hidden)}
      ${statCard('图片数', stats.images)}
    </div>
    ${state.catalogNotice ? `<p class="toolbar-note" role="status">${escHtml(state.catalogNotice)}</p>` : ''}
    <div class="dash-split">
      <section class="dash-box">
        <h2>分类分布</h2>
        ${COMMUNITY_CATEGORIES.map(cat => barRow(cat, cats[cat] || 0, maxCat)).join('') || '<p class="toolbar-note">暂无分类数据</p>'}
      </section>
      <section class="dash-box">
        <h2>待办</h2>
        <div class="todo-list">
          ${todoItem('待审投稿', counts.pending || 0)}
          ${todoItem('反馈进行中', state.feedbackStatus === 'pending' ? state.feedbackItems.length : '-')}
          ${todoItem('NSFW 内容', stats.nsfw || 0)}
          ${todoItem('已删除留档', counts.deleted || 0)}
        </div>
      </section>
    </div>
    ${renderLikesOverview(stats.likes)}`;
}

function renderLikesOverview(rawLikes) {
  const likes = normalizeLikes(rawLikes);
  if (!likes.available) {
    return `
      <section class="likes-overview is-unavailable" aria-labelledby="likesOverviewTitle">
        <div class="dash-section-head">
          <div>
            <p class="eyebrow">Engagement</p>
            <h2 id="likesOverviewTitle">喜欢互动</h2>
          </div>
          <span class="availability-chip">暂不可用</span>
        </div>
        <p class="likes-unavailable">喜欢统计暂时不可用，投稿、分类与待办统计仍可正常使用。</p>
      </section>`;
  }

  const trend = likes.trend14d;
  const totalAdds = trend.reduce((sum, day) => sum + day.adds, 0);
  const totalRemoves = trend.reduce((sum, day) => sum + day.removes, 0);
  const totalNet = trend.reduce((sum, day) => sum + day.net, 0);
  const maxActivity = Math.max(1, ...trend.flatMap(day => [day.adds, day.removes]));
  const trendLabel = `近 14 日新增 ${pluralCount(totalAdds)}，取消 ${pluralCount(totalRemoves)}，净增长 ${signedCount(totalNet)}`;

  return `
    <section class="likes-overview" aria-labelledby="likesOverviewTitle">
      <div class="dash-section-head">
        <div>
          <p class="eyebrow">Engagement</p>
          <h2 id="likesOverviewTitle">喜欢互动</h2>
        </div>
        <span class="availability-chip is-online">匿名设备近似去重</span>
      </div>
      <div class="like-stat-grid">
        ${statCard('总喜欢', likes.total)}
        ${statCard('独立设备', likes.uniqueDevices)}
        ${statCard('获得喜欢的投稿', likes.likedEntries)}
      </div>
      <div class="likes-split">
        <section class="dash-box like-trend-box">
          <div class="dash-box-head">
            <h3>近 14 日趋势</h3>
            <span class="net-chip ${netClass(totalNet)}">${signedCount(totalNet)}</span>
          </div>
          ${trend.length ? `
            <div class="trend-legend" aria-hidden="true">
              <span class="is-add">新增 ${pluralCount(totalAdds)}</span>
              <span class="is-remove">取消 ${pluralCount(totalRemoves)}</span>
            </div>
            <ol class="like-trend-chart" aria-label="${escAttr(trendLabel)}">
              ${trend.map((day, index) => trendDay(day, index, trend.length, maxActivity)).join('')}
            </ol>` : '<p class="likes-empty">近 14 日暂无互动变化。</p>'}
        </section>
        <section class="dash-box likes-top-box">
          <div class="dash-box-head">
            <h3>Top 10 热门投稿</h3>
            <span>${pluralCount(likes.top.length)} 条</span>
          </div>
          ${likes.top.length ? `<ol class="likes-top-list">${likes.top.map(topLikeRow).join('')}</ol>` : '<p class="likes-empty">还没有投稿获得喜欢。</p>'}
        </section>
      </div>
    </section>`;
}

function normalizeLikes(rawLikes) {
  if (!rawLikes || rawLikes.available !== true) {
    return { available: false, total: 0, uniqueDevices: 0, likedEntries: 0, trend14d: [], top: [] };
  }
  const trend14d = Array.isArray(rawLikes.trend14d) ? rawLikes.trend14d.slice(-14).map(day => {
    const adds = nonNegativeCount(day?.adds);
    const removes = nonNegativeCount(day?.removes);
    const suppliedNet = Number(day?.net);
    return {
      date: String(day?.date || ''),
      adds,
      removes,
      net: Number.isFinite(suppliedNet) ? Math.trunc(suppliedNet) : adds - removes,
    };
  }) : [];
  const top = Array.isArray(rawLikes.top) ? rawLikes.top
    .filter(item => item && typeof item === 'object')
    .slice(0, 10)
    .map(item => ({
      id: String(item.id || ''),
      title: String(item.title || ''),
      status: String(item.status || ''),
      category: Array.isArray(item.category)
        ? item.category.map(value => String(value || ''))
        : String(item.category || ''),
      likeCount: nonNegativeCount(item.likeCount),
    })) : [];
  return {
    available: true,
    total: nonNegativeCount(rawLikes.total),
    uniqueDevices: nonNegativeCount(rawLikes.uniqueDevices),
    likedEntries: nonNegativeCount(rawLikes.likedEntries),
    trend14d,
    top,
  };
}

function trendDay(day, index, length, maxActivity) {
  const showDate = index === 0 || index === Math.floor((length - 1) / 2) || index === length - 1;
  const date = shortDate(day.date);
  const label = `${day.date || '未知日期'}：新增 ${pluralCount(day.adds)}，取消 ${pluralCount(day.removes)}，净增长 ${signedCount(day.net)}`;
  return `
    <li class="like-trend-day${day.adds ? ' has-add' : ''}${day.removes ? ' has-remove' : ''}"
        style="--like-add:${((day.adds / maxActivity) * 42).toFixed(2)}%;--like-remove:${((day.removes / maxActivity) * 42).toFixed(2)}%"
        aria-label="${escAttr(label)}" title="${escAttr(label)}">
      <span class="like-trend-bars" aria-hidden="true"><i class="like-bar-add"></i><i class="like-bar-remove"></i></span>
      <span class="like-trend-date" aria-hidden="true">${showDate ? escHtml(date) : ''}</span>
    </li>`;
}

function topLikeRow(item, index) {
  const category = Array.isArray(item.category) ? item.category[0] : item.category;
  const status = STATUS_LABELS[item.status] || item.status || '未知状态';
  const title = item.title || item.id || '未命名投稿';
  return `
    <li class="likes-top-row">
      <span class="likes-top-rank">${index + 1}</span>
      <div class="likes-top-main">
        <b title="${escAttr(title)}">${escHtml(title)}</b>
        <div class="likes-top-meta">
          <span class="badge accent">${escHtml(normalizeCommunityCategory(category))}</span>
          <span>${escHtml(status)}</span>
        </div>
      </div>
      <strong class="likes-top-count" aria-label="${escAttr(`${pluralCount(item.likeCount)} 个喜欢`)}"><span aria-hidden="true">♥</span> ${escHtml(pluralCount(item.likeCount))}</strong>
    </li>`;
}

function nonNegativeCount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.trunc(number)) : 0;
}

function signedCount(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number) || number === 0) return '0';
  return `${number > 0 ? '+' : '−'}${pluralCount(Math.abs(number))}`;
}

function netClass(value) {
  const number = Number(value || 0);
  if (number > 0) return 'is-positive';
  if (number < 0) return 'is-negative';
  return '';
}

function shortDate(value) {
  const text = String(value || '');
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  return iso ? `${iso[2]}/${iso[3]}` : text.slice(0, 10);
}

export function renderToolbar() {
  const toolbar = $('#toolbar');
  if (state.view === 'dashboard') {
    toolbar.innerHTML = '';
    toolbar.hidden = true;
    return;
  }
  toolbar.hidden = false;
  if (state.view === 'feedback') {
    const items = currentFeedbackItems();
    const page = state.feedbackPage;
    const range = page.total ? `${page.offset + 1}–${page.offset + state.feedbackItems.length}` : '0';
    toolbar.innerHTML = `
      <div class="segmented">
        ${Object.entries(FEEDBACK_LABELS).map(([key, label]) => `<button type="button" data-feedback-status="${key}" class="${state.feedbackStatus === key ? 'on' : ''}">${label}</button>`).join('')}
      </div>
      <span class="toolbar-note">${state.loading ? '加载中…' : `第 ${range} / ${pluralCount(page.total)} 条 · 本页匹配 ${pluralCount(items.length)} 条`}</span>
      <span class="spacer"></span>
      <button class="soft-btn" type="button" data-feedback-page="previous"${state.loading || state.busy || !page.offset ? ' disabled' : ''}>上一页</button>
      <button class="soft-btn" type="button" data-feedback-page="next"${state.loading || state.busy || !page.nextCursor ? ' disabled' : ''}>下一页</button>
      <button class="soft-btn" type="button" data-reload>刷新反馈</button>`;
    return;
  }

  const statusSelect = state.view === 'content'
    ? `<div class="segmented" role="tablist" aria-label="内容状态">${COMMUNITY_STATUSES.map(status => `<button type="button" role="tab" data-content-status="${status}" aria-selected="${state.status === status}" class="${state.status === status ? 'on' : ''}">${STATUS_LABELS[status]}</button>`).join('')}</div>`
    : `<span class="toolbar-note">待审队列</span>`;
  const items = currentItems();
  const selectable = batchItems(items);
  const selected = selectionCounts(selectable);
  const allVisibleSelected = selectable.length > 0 && selected.visible === selectable.length;
  const someVisibleSelected = selected.visible > 0 && !allVisibleSelected;
  const selectionText = selected.total
    ? `已选 ${selected.total} 条（当前可见 ${selected.visible}${selected.hidden ? `，隐藏 ${selected.hidden}` : ''}）`
    : '未选择内容';
  toolbar.innerHTML = `
    ${statusSelect}
    <select id="categoryFilter" aria-label="分类">
      <option value="">全部分类</option>
      ${COMMUNITY_CATEGORIES.map(cat => `<option value="${escAttr(cat)}"${state.category === cat ? ' selected' : ''}>${escHtml(cat)}</option>`).join('')}
    </select>
    <select id="nsfwFilter" aria-label="分级">
      <option value="">全部分级</option>
      <option value="sfw"${state.nsfw === 'sfw' ? ' selected' : ''}>只看 SFW</option>
      <option value="nsfw"${state.nsfw === 'nsfw' ? ' selected' : ''}>只看 NSFW</option>
    </select>
    ${renderModerationFilter()}
    ${selectable.length || !items.length || selected.total ? `<label class="check-line">
      <input id="selectAllVisible" type="checkbox"${allVisibleSelected ? ' checked' : ''}${!selectable.length || state.busy ? ' disabled' : ''}>
      全选当前 ${selectable.length} 条${selectable.length < items.length ? '预览投稿' : ''}
    </label>
    <span class="toolbar-note">${selectionText}</span>` : ''}
    ${selected.total ? '<button class="ghost-btn" type="button" data-clear-selection>清空选择</button>' : ''}
    <span class="spacer"></span>
    ${selected.total ? renderBatchControls(state.status) : selectable.length ? '<span class="toolbar-note">勾选后批量操作</span>' : ''}
    ${state.catalogNotice ? `<span class="toolbar-note" role="status">${escHtml(state.catalogNotice)}</span>` : ''}
    ${renderBatchFailures()}`;
  const selectAll = $('#selectAllVisible', toolbar);
  if (selectAll) {
    selectAll.indeterminate = someVisibleSelected;
    selectAll.setAttribute('aria-checked', someVisibleSelected ? 'mixed' : String(allVisibleSelected));
  }
}

export function renderList() {
  const list = $('#list');
  clearProtectedImages(list);
  const empty = $('#empty');
  empty.textContent = '暂无内容';
  if (state.view === 'dashboard') {
    list.innerHTML = '';
    empty.hidden = true;
    return;
  }
  if (state.view === 'feedback') {
    const items = currentFeedbackItems();
    list.innerHTML = items.map(feedbackRow).join('');
    empty.hidden = items.length > 0;
    return;
  }
  const items = currentItems();
  list.innerHTML = items.map(contentRow).join('');
  loadProtectedImages(list);
  empty.hidden = items.length > 0;
  if (!items.length && !state.items.length && state.status === 'pending' && state.previewCatalog) {
    empty.innerHTML = '暂无待审投稿 <button type="button" class="soft-btn" data-open-published>查看已发布作品 · 管理预览精选</button>';
  }
}

export function renderDetail() {
  const detail = $('#detail');
  clearProtectedImages(detail);
  const hasOpenDetail = state.view === 'feedback'
    ? !!selectedFeedback()
    : state.view !== 'dashboard' && !!selectedItem();
  detail.classList.toggle('is-open', hasOpenDetail);
  detail.dataset.open = hasOpenDetail ? 'true' : 'false';
  detail.dataset.dirty = state.dirty ? 'true' : 'false';
  document.body.classList.toggle('detail-open', hasOpenDetail);
  if (state.view === 'feedback') detail.innerHTML = renderFeedbackDetail(selectedFeedback());
  else if (state.view === 'dashboard') detail.innerHTML = `<div class="detail-empty"><b>运营提示</b><span>切到投稿内容后，可以在这里审核和编辑条目。</span></div>`;
  else {
    const item = selectedItem();
    detail.innerHTML = renderCommunityDetail(item);
    loadProtectedImages(detail);
    if (item) verifyPendingParams(item, () => !state.loading && state.view === 'content' && selectedItem() === item);
  }
}

function contentRow(item) {
  const catalog = isCatalogItem(item);
  const img = (item.images || [])[Number(item.coverIndex || 0)] || (item.images || [])[0];
  const category = normalizeCommunityCategory((item.category || [])[0]);
  const checked = state.selectedIds.has(item.id) ? ' checked' : '';
  if (item.status === 'pending') {
    const id = escAttr(item.id);
    const signals = reviewSignals(item).map(signal => `<span class="badge ${signal.tone}">${escHtml(signal.text)}</span>`).join('');
    return `<article class="content-row queue-review-card ${state.selectedId === item.id ? 'on' : ''}" data-id="${id}" aria-selected="${state.selectedId === item.id}">
      <div class="queue-cover">${img ? `<img class="thumb" loading="lazy" ${reviewImageSource(img.file)} alt="${escAttr(item.title || '作品封面')}">` : '<div class="thumb empty">无图</div>'}
        <input type="checkbox" data-select-id="${id}"${checked} aria-label="选择 ${escAttr(item.title)}"></div>
      <div class="row-main"><div class="review-signals">${signals}${item.nsfw ? '<span class="badge red">NSFW</span>' : ''}</div>
        <h3>${escHtml(item.title || '未命名投稿')}</h3>
        <div class="row-meta"><span>${escHtml(item.authorUid ? `${item.submitter} (#${item.authorUid})` : (item.submitter || '匿名'))}</span><span>${escHtml(category)}</span><span>${(item.images || []).length} 张图</span></div>
        ${moderationReasonLine(item)}
        <p class="queue-prompt">${escHtml(item.prompt || item.comment || '无提示词')}</p>
        <div class="queue-actions"><button type="button" data-queue-action="approve">${item.styleOriginal ? '通过，仅作返图' : '通过'}</button>${item.styleOriginal ? '' : '<button type="button" data-queue-action="feature">精选并通过</button>'}
          <button type="button" data-queue-action="nsfw">${item.nsfw ? '改为常规级' : '标为 NSFW'}</button><button type="button" data-queue-action="reject" aria-expanded="false">退回</button>
          <button type="button" data-pick-id="${id}">详情</button></div>
        <div class="queue-reject" hidden><label>给投稿人的退回原因<select><option value="">请选择</option><option>请补全提示词后重投</option><option>请补充作品来源或授权说明</option><option>图片与所填提示词不符</option><option>重复投稿</option></select></label>
          <input aria-label="自定义退回原因" maxlength="200" placeholder="或填写具体原因"><button type="button" data-queue-action="reject-confirm">确认退回</button></div>
      </div></article>`;
  }
  return `
    <article class="content-row ${state.selectedId === item.id ? 'on' : ''}" data-id="${escAttr(item.id)}" aria-selected="${state.selectedId === item.id}">
      ${catalog ? '' : `<input type="checkbox" data-select-id="${escAttr(item.id)}"${checked}${state.busy ? ' disabled' : ''} aria-label="选择 ${escAttr(item.title)}">`}
      ${img ? `<img class="thumb" ${reviewImageSource(img.file)} loading="lazy" alt="">` : '<div class="thumb empty">无图</div>'}
      <div class="row-main">
        <div class="row-title">
          <b>${escHtml(item.title || '未命名投稿')}</b>
          <span class="badge accent">${escHtml(category)}</span>
          ${item.nsfw ? '<span class="badge red">NSFW</span>' : ''}
          ${item.featured ? `<span class="badge accent">${catalog ? '预览精选' : '精选'}</span>` : ''}
          ${item.nominate ? '<span class="badge">待入典</span>' : ''}
          ${item.duplicateImages?.length ? '<span class="badge red">相同图片</span>' : ''}
          ${item.images?.some(image => image.params?.verified) ? '<span class="badge green">原图参数已验证</span>' : ''}
          ${moderationBadge(item)}
        </div>
        <div class="row-meta">
          <span>${escHtml(item.authorUid ? `${item.submitter} (#${item.authorUid})` : (item.submitter || '匿名'))}</span>
          <span>${(item.images || []).length} 张图</span>
          <span>${escHtml(formatDate(item.createdAt, false))}</span>
          <span>${catalog ? '正式站公开作品' : escHtml(STATUS_LABELS[item.status] || item.status)}</span>
        </div>
        <div class="row-prompt">${escHtml(item.prompt || item.comment || '无 prompt')}</div>
      </div>
      <div class="row-actions">
        <button class="mini-btn" type="button" data-pick-id="${escAttr(item.id)}">详情</button>
      </div>
    </article>`;
}

function moderationBadge(item) {
  const label = moderationLabel(item);
  return label ? `<span class="badge ${label.tone}">${escHtml(label.text)}</span>` : '';
}

function renderModerationFilter() {
  const options = moderationFilterOptions(state.status);
  if (!options.length) return '';
  return `<select id="moderationFilter" aria-label="机审结论">
      <option value="">全部机审结论</option>
      ${options.map(([value, label]) => `<option value="${value}"${state.moderation === value ? ' selected' : ''}>${escHtml(label)}</option>`).join('')}
    </select>`;
}

function feedbackRow(item) {
  const ctx = item.context || {};
  const entry = ctx.entry || {};
  const directory = feedbackDirectory(item);
  const progressStatus = feedbackProgressStatus(item);
  const progress = feedbackProgressInfo(progressStatus);
  return `
    <article class="content-row feedback-row ${state.selectedFeedbackId === item.id ? 'on' : ''}" data-feedback-id="${escAttr(item.id)}">
      <span class="badge accent">${escHtml(item.typeLabel || item.type || '反馈')}</span>
      <div class="row-main">
        <div class="row-title">
          <b>${escHtml(item.description || '无描述')}</b>
          <span class="badge ${feedbackProgressBadgeClass(progressStatus)}">${escHtml(progress.label)}</span>
        </div>
        <div class="row-meta">
          <span>${escHtml(formatDate(item.createdAt))}</span>
          <span>${escHtml(item.contact || '未留联系方式')}</span>
          <span class="fb-context-chip">${escHtml(entry.title || entry.id || '无关联词条')}</span>
          ${directory ? `<span class="fb-path-chip" title="${escAttr(directory)}">目录 · ${escHtml(directory)}</span>` : ''}
          ${item.adminReply ? '<span class="badge green">已回复</span>' : ''}
          ${item.publicVisible
            ? '<span class="badge accent">公开中</span>'
            : '<span class="badge">未公开</span>'}
        </div>
      </div>
      <div class="row-actions">
        <button class="mini-btn" type="button" data-pick-feedback="${escAttr(item.id)}">详情</button>
      </div>
    </article>`;
}

function statCard(label, value) {
  return `<section class="stat-card"><span>${escHtml(label)}</span><b>${pluralCount(value)}</b></section>`;
}

function barRow(label, value, max) {
  const n = Number(value || 0);
  const pct = n ? Math.max(3, Math.round((n / max) * 100)) : 0;
  return `<div class="bar-row"><span>${escHtml(label)}</span><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div><b>${pluralCount(value)}</b></div>`;
}

function todoItem(label, value) {
  return `<div class="todo-item"><span>${escHtml(label)}</span><b>${escHtml(pluralCount(value))}</b></div>`;
}

function renderBatchControls(status) {
  const actions = BATCH_ACTIONS_BY_STATUS[status] || [];
  const disabled = state.busy ? ' disabled' : '';
  const labels = {
    approve: ['批量通过', 'primary-btn'],
    reject: ['批量拒绝', 'danger-btn'],
    publish: [status === 'deleted' ? '重新上架' : '批量上架', 'primary-btn'],
    unpublish: ['批量下架', 'soft-btn'],
    delete: ['批量删除', 'danger-btn'],
    restore: ['恢复为下架', 'soft-btn'],
    purge: ['永久删除', 'danger-btn'],
  };
  const category = actions.includes('moveCategory') ? `
    <select id="batchCategory" aria-label="批量分类"${disabled}>
      <option value="">移动分类</option>
      ${COMMUNITY_CATEGORIES.map(cat => `<option value="${escAttr(cat)}">${escHtml(cat)}</option>`).join('')}
    </select>
    <button class="soft-btn" type="button" data-batch-action="moveCategory"${disabled}>应用分类</button>` : '';
  const buttons = actions.filter(action => action !== 'moveCategory').map(action => {
    const [label, cls] = labels[action] || [action, 'soft-btn'];
    return `<button class="${cls}" type="button" data-batch-action="${action}"${disabled}>${label}</button>`;
  }).join('');
  return category + buttons;
}

function renderBatchFailures() {
  if (!state.batchFailures.length) return '';
  return `
    <details class="copy-block" open style="flex-basis:100%;max-height:none">
      <summary>上次批量操作失败 ${state.batchFailures.length} 条</summary>
      <ul>${state.batchFailures.map(failure => `<li><code>${escHtml(failure.id)}</code>：${escHtml(failure.error || '操作失败')}</li>`).join('')}</ul>
      <button class="soft-btn" type="button" data-retry-failed${state.busy ? ' disabled' : ''}>仅重试失败项</button>
      <button class="ghost-btn" type="button" data-dismiss-failures>收起并清除</button>
    </details>`;
}
