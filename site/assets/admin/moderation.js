import { adminApi, mutateCommunity } from './api.js';
import { autoModerationApplied, DEFAULT_COMMUNITY_CATEGORY, escHtml, formatDate, moderationOf, normalizeCommunityCategory } from './state.js';
import { setButtonBusy } from '../app/ui-motion.js';

// 共创机审在审核页上的显示：列表徽标、详情里的逐图结论、按机审结论筛选、侧栏的开关。
// 结论字段由 functions/_community-moderation.js 的 normalizeModeration 写入。

export const MODERATION_MODE_LABELS = { off: '关', shadow: '只给建议', enforce: '自动处理' };
const DECISION_LABELS = { approve: '通过', reject: '退回', hold: '转人工' };
const REJECT_LABELS = { scale: '尺度', gore: '重口', mismatch: '图文不符' };
const CONSISTENT_LABELS = { yes: '一致', partial: '部分一致', no: '不一致' };
const SIGNATURE_LABELS = { ok: '签名通过', bad: '签名不符', swapped: '签名原图换了提示词', none: '无签名' };
// 服务器端 工具箱/共创机审 写的标记代号。
const FLAG_LABELS = {
  injection: '注入', minor: '幼态', realistic: '写实照片', spam: '广告或二维码', screenshot: '截图或表情包',
  artist_only: '只有画师串', refused: '模型拒答', failed: '调用失败', daily_cap: '当日额度用完', comment_contact: '说明里有链接或联系方式',
  orig_mismatch: '原图和展示图不同', prompt_swapped: '签名原图换了提示词', too_many_tags: '提示词过长',
};

// 当前的自动处理、历史自动处理和只给建议各自显示。
export function moderationLabel(item) {
  const m = moderationOf(item);
  if (!m) return null;
  const code = REJECT_LABELS[m.rejectCode] ? ' · ' + REJECT_LABELS[m.rejectCode] : '';
  if (m.applied === 'approve' || m.applied === 'reject') {
    const decision = DECISION_LABELS[m.applied];
    if (autoModerationApplied(item)) return { text: '机审自动' + decision + code, tone: m.applied === 'approve' ? 'green' : 'red' };
    return { text: '机审曾自动' + decision + code, tone: '' };
  }
  if (m.decision === 'hold') return { text: '机审转人工', tone: 'amber' };
  return { text: '机审建议' + DECISION_LABELS[m.decision] + code, tone: m.decision === 'approve' ? 'green' : 'red' };
}

export function moderationSignals(item) {
  const m = moderationOf(item);
  if (!m) return [];
  const badges = [moderationLabel(item)];
  // NSFW 区开着时，常规区的稿被判成 NSFW：建议改投（新后台有「改投「NSFW 区」并通过」）。
  if (m.suggestZone === 'nsfw' && !item.nsfw) badges.push({ text: '建议改投 NSFW 区', tone: 'amber' });
  const chosen = normalizeCommunityCategory((item.category || [])[0]);
  if (m.categoryFrom && m.suggestedCategory) {
    badges.push({ text: `机审将分类由「${m.categoryFrom}」改为「${m.suggestedCategory}」`, tone: '' });
  }
  else if (m.suggestedCategory && m.suggestedCategory !== chosen && chosen !== DEFAULT_COMMUNITY_CATEGORY) {
    badges.push({ text: `机审建议分类：${m.suggestedCategory}`, tone: '' });
  }
  return badges;
}

// 列表卡片上的一行理由；没有就不显示。
export function moderationReasonLine(item) {
  const m = moderationOf(item);
  if (!m || !m.reasons?.length || m.decision === 'approve') return '';
  return `<p class="queue-moderation">机审：${escHtml(m.reasons.slice(0, 3).join('；'))}</p>`;
}

export function moderationFilterOptions(status) {
  if (status === 'pending') return [['hold', '机审转人工'], ['approve', '机审建议通过'], ['reject', '机审建议退回'], ['none', '机审还没看']];
  if (status === 'approved') return [['auto', '机审自动通过'], ['manual', '人工通过']];
  if (status === 'rejected') return [['auto', '机审自动退回'], ['manual', '人工退回']];
  return [];
}

export function renderModerationDetail(item) {
  const m = moderationOf(item);
  if (!m) return '';
  const images = Array.isArray(m.images) ? m.images : [];
  const meta = [
    `${MODERATION_MODE_LABELS[m.mode] || m.mode || '未知开关'}时审核`,
    formatDate(m.checkedAt),
    [m.model, m.policy].filter(Boolean).join(' · '),
  ].filter(Boolean).join(' · ');
  // 整篇理由已按「图 N：…」列出的，逐图那行不再重复。
  const listed = new Set(m.reasons || []);
  return `<details class="review-moderation"${m.decision === 'approve' ? '' : ' open'}>
    <summary>${escHtml(moderationLabel(item).text)}</summary>
    ${m.reasons?.length ? `<ul>${m.reasons.map(reason => `<li>${escHtml(reason)}</li>`).join('')}</ul>` : ''}
    ${images.length ? `<ol class="review-moderation-images">${images.map(v => imageLine(v, listed)).join('')}</ol>` : ''}
    ${m.suggestedCategory ? `<p>建议分类：${escHtml(m.suggestedCategory)}${m.categoryFrom ? `（原为「${escHtml(m.categoryFrom)}」，通过时已改）` : ''}</p>` : ''}
    <p class="review-moderation-meta">${escHtml(meta)}</p>
  </details>`;
}

function imageLine(v, listed) {
  const reason = v.reason && !listed.has(`图 ${Number(v.index) + 1}：${v.reason}`) ? v.reason : '';
  const parts = [
    DECISION_LABELS[v.outcome] || v.outcome,
    `尺度 ${v.safety}`,
    v.gore ? `重口 ${v.gore}` : '',
    v.consistent ? `${CONSISTENT_LABELS[v.consistent] || v.consistent}${v.judged ? `（矛盾 ${v.contradictions} / ${v.judged}）` : ''}` : '',
    SIGNATURE_LABELS[v.signature] || '',
    `WD 露骨 ${Number(v.wdExplicit || 0).toFixed(2)}`,
    ...(v.flags || []).map(flag => FLAG_LABELS[flag] || flag),
  ].filter(Boolean);
  return `<li><b>图 ${Number(v.index) + 1}</b> ${escHtml([...new Set(parts)].join(' · '))}${reason ? `<br><span>${escHtml(reason)}</span>` : ''}</li>`;
}

/* ---- 侧栏开关 ---- */

function providerUnavailable(status) {
  return status?.online && status.heartbeat?.available === false;
}

// 服务器报不可用有两种原因：每日自检没过停审，或中转站断线。
function unavailableText(status) {
  return status.heartbeat?.blocked ? '每日自检没过，自动处理暂停' : '中转站暂不可用';
}

function onlineText(status) {
  const beat = status?.heartbeat;
  if (!beat?.at) return '服务器还没连上过';
  const minutes = Math.max(0, Math.round((Date.now() - beat.at) / 60000));
  const when = minutes < 1 ? '刚刚' : minutes < 60 ? `${minutes} 分钟前` : formatDate(beat.at);
  const detail = [beat.model, beat.policy].filter(Boolean).join(' · ');
  const provider = providerUnavailable(status) ? '，' + unavailableText(status) : '';
  return `服务器${status.online ? '在线' : '离线'}${provider}，上次心跳：${when}${detail ? `（${detail}）` : ''}`;
}

function navText(status) {
  if (!status) return '…';
  const mode = MODERATION_MODE_LABELS[status.mode] || '关';
  if (status.mode === 'off') return mode;
  if (!status.online) return `${mode} · 离线`;
  return providerUnavailable(status) ? `${mode} · ${unavailableText(status)}` : mode;
}

export function bindModerationSwitch(onError) {
  const button = document.getElementById('moderationBtn'), dialog = document.getElementById('moderationDialog');
  if (!button || !dialog) return { refresh() {} };
  const label = button.querySelector('[data-moderation-nav]');
  const form = dialog.querySelector('form'), message = dialog.querySelector('[role=status]');
  const online = dialog.querySelector('[data-moderation-online]'), save = form.querySelector('[type=submit]');
  let current = null, ticket = 0;

  function show(status) {
    current = status;
    label.textContent = navText(status);
    button.classList.toggle('is-warning', Boolean(status && status.mode !== 'off' && (!status.online || providerUnavailable(status))));
  }
  async function refresh() {
    try {
      const { moderation } = await adminApi('/api/admin/community/moderation');
      show(moderation);
      return moderation;
    } catch (error) {
      label.textContent = '读取失败';
      if (error.unauthorized) onError(error);
      throw error;
    }
  }
  function fill(status) {
    for (const input of form.elements.mode) input.checked = input.value === status.mode;
    online.textContent = onlineText(status);
    message.textContent = status.by === 'runner' && status.note ? `服务器在 ${formatDate(status.updatedAt)} 自动改成了「只给建议」：${status.note}` : '';
  }
  button.onclick = async () => {
    const run = ++ticket;
    if (current) fill(current);
    dialog.showModal();
    save.disabled = true;
    try {
      const status = await refresh();
      if (run === ticket && dialog.open) fill(status);
    } catch (error) {
      if (run === ticket && dialog.open) message.textContent = error.unauthorized ? '' : error.message;
      if (error.unauthorized) dialog.close();
    } finally {
      if (run === ticket && dialog.open) save.disabled = false;
    }
  };
  dialog.querySelector('[data-moderation-close]').onclick = () => dialog.close();
  dialog.onclose = () => { ticket++; };
  form.onsubmit = async event => {
    event.preventDefault();
    const mode = form.elements.mode.value;
    if (!mode) return;
    const run = ticket;
    save.disabled = true; setButtonBusy(save, true);
    message.textContent = '正在保存…';
    try {
      const { moderation } = await mutateCommunity('moderation', { mode });
      show(moderation);
      if (run === ticket && dialog.open) dialog.close();
    } catch (error) {
      if (error.unauthorized) { dialog.close(); onError(error); }
      else if (run === ticket) message.textContent = error.message;
    } finally {
      setButtonBusy(save, false);
      if (run === ticket && dialog.open) save.disabled = false;
    }
  };
  return { refresh: () => refresh().catch(() => {}) };
}
