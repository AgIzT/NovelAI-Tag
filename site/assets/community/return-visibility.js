import { isEntryAccessBlocked, isR18gEntry } from '../app/access.js';
import { isContentBlocked } from '../app/content-blocking.js';
import { returnZone } from './return-relations.js';

const sourced = new WeakMap();
export function visibleReturnWork(entry) {
  if (!entry || isR18gEntry(entry) || (returnZone(entry) && !entry.communityFeatures?.nsfwZone)) return false;
  // 从其它书、收藏页或我的投稿进入时，个人屏蔽仍按绘集里的 ID 生效。
  if (!sourced.has(entry)) sourced.set(entry, { ...entry, _srcCodexId: 'community' });
  const item = sourced.get(entry);
  return !isEntryAccessBlocked(item) && !isContentBlocked(item);
}
