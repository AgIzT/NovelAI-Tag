import { t as uiText, uiMsg } from '../../../site/assets/app/ui-language.js';
// 与弹窗生命周期分开。已选图片和文本在收起后保留，切换来源或完成提交时整体释放。
import { combineReturns, newReturnChoice } from '../return-choice.js';

export function emptyDraft(category) {
  return {
    files: [], activeIndex: 0, mode: 'set',
    shared: { title: '', category }, context: {}, returnChoice: newReturnChoice(), negativeOpen: false,
    tags: '', comment: '', anonymous: false, consent: false,
    groupKey: '', frozenGroup: null, todays: [], error: '', invalid: null,
  };
}

export function needsReplacement(context, next) {
  return context.refEntry?.entryId !== next.refEntry?.entryId || context.refEntry?.codexId !== next.refEntry?.codexId ||
    JSON.stringify(context.returnSourceIds || []) !== JSON.stringify(next.returnSourceIds || []) ||
    context.topic !== next.topic || context.prompt !== next.prompt || context.negative !== next.negative ||
    JSON.stringify(context.characterPrompts || []) !== JSON.stringify(next.characterPrompts || []);
}

export function sourceOf(options, canPrefill = () => true) {
  const { refEntry, topic, prompt, negative, characterPrompts, returnSourceNsfw } = options;
  const returnSourceIds = (options.returnSourceIds || []).filter(canPrefill);
  if (!refEntry && !topic && !prompt && !negative && !characterPrompts?.length && !returnSourceIds.length) return null;
  return { refEntry, topic, prompt, negative, characterPrompts, returnSourceIds, returnSourceNsfw };
}

export function syncIdentity(p, account) {
  p.account = account;
  if (!account.user) p.anonymous = false;
}

export function byline(p, displayName) {
  const { user, available } = p.account;
  const named = user && !p.anonymous;
  const name = named ? displayName(user.displayName, user.uid) || uiText('已登录账号') : uiText('匿名投稿');
  let note;
  if (!user) note = available ? uiText('游客匿名公开 · 登录后可署名') : uiText('当前以匿名方式公开展示');
  else if (p.anonymous) note = uiText('对外匿名 · 可在「我的投稿」管理');
  else note = user.authorUrl ? uiText('账号署名公开并附创作者主页') : uiText('以当前账号署名与头像公开');
  return { name, note, avatar: named ? user : {}, login: available && !user, signedIn: Boolean(user) };
}

// 从法典直接投稿只读取分区开关和本期征集，无需下载绘集列表。
export async function refreshZone(source, sync) {
  if (source.peek()) return;
  try { await source.readMeta(); sync(); } catch { /* 沿用已有分区状态。 */ }
}

export function canRemove(p, item) {
  if (p.editing && (p.files.length <= 1 || p.parsing)) return false;
  return Boolean(item && !p.busy && !p.frozenGroup && !item.submitted && !item.frozen);
}

export function removeImage(p, index) {
  const [image] = p.files.splice(index, 1);
  URL.revokeObjectURL(image.url);
  if (image.error || p.invalid?.key === image.requestKey) {
    p.error = '';
    p.invalid = null;
  }
  const active = p.activeIndex - (index < p.activeIndex ? 1 : 0);
  p.activeIndex = Math.max(0, Math.min(active, p.files.length - 1));
  if (p.files.length === 1 && p.mode === 'batch' && !p.files[0].frozen) {
    const { title, category, requestKey } = p.files[0];
    p.mode = 'set';
    p.shared = { title, category };
    p.returnChoice = combineReturns(p.files);
    p.groupKey = requestKey;
  }
}

export function batchLimitText(p, limits) {
  const { user, available } = p.account;
  const perDay = user ? limits.account : limits.guest;
  if (p.mode !== 'batch' || p.remaining <= perDay) return '';
  const options = [!p.fixed && uiText('合为套图'), user ? uiText('移除几张') : available && uiText('登录后逐张投稿')].filter(Boolean);
  return uiMsg('{0}每天最多投 {1} 篇{2}。', user ? uiText('每个账号') : uiText('未登录'), perDay, options.length ? uiText('，可') + options.join(uiText('或')) : '');
}
