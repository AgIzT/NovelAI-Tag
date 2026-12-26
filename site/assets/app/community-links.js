/* 绘集卡片、详情和作者页统一读取当前可见的关系。收藏、搜索只带了部分稿件，
   反查时要回到公开快照，并在「社区绘集」这本书里核对个人屏蔽。 */
import { state } from './state.js';
import { esc } from './utils.js';
import { isEntryAccessBlocked } from './access.js';
import { isContentBlocked } from './content-blocking.js';
import { communityRelations } from './community-codex.js';

function visible(entry) {
  const item = state.codex?.id === 'community' || entry._srcCodexId
    ? entry : { ...entry, _srcCodexId: 'community' };
  return !isEntryAccessBlocked(item) && !isContentBlocked(item);
}

export function visibleCommunityLinks(entry) {
  const entries = state.codex?.id === 'community' ? state.codex.entries : undefined;
  return communityRelations(entry, entries, visible);
}

// 一篇引用了同一创作者的多篇作品，在该作者页只出现一次。
export function receivedWorks(creator) {
  const ids = new Set();
  for (const item of creator) {
    for (const child of visibleCommunityLinks(item).returns) ids.add(child.communityId);
  }
  return ids;
}

export function linkLabel(source) {
  return '↩ 返图自 ' + (source.author || '匿名') + ' · 《' + source.title + '》';
}

// 来源和关联入口最多各占一行；与 community-detail.css 里的 .hub-link-row 同步。
export function communityLinksHeight(entry) {
  const links = visibleCommunityLinks(entry);
  return (links.sources.length ? 30 : 0) + (links.returns.length || links.peers.length ? 30 : 0);
}

export function paintCommunityLinks(foot, entry) {
  const { sources, returns, peers } = visibleCommunityLinks(entry);
  let box = foot.parentElement?.querySelector('.hub-card-links');
  if (!sources.length && !returns.length && !peers.length) {
    box?.remove();
    return;
  }
  if (!box) {
    box = document.createElement('div');
    box.className = 'hub-card-links';
    foot.before(box);
  }
  const id = esc(entry.communityId);
  const button = (action, value, text, title = text) =>
    `<button type="button" class="hub-work-link ui-press" data-hub-${action}="${value}" title="${esc(title)}" aria-label="${esc(title)}">${esc(text)}</button>`;
  const row = html => html ? `<div class="hub-link-row">${html}</div>` : '';
  const html = row(sources.length ? button('related', esc(sources[0].communityId), linkLabel(sources[0]))
    + (sources.length > 1 ? button('sources', id, '+' + (sources.length - 1), '查看全部 ' + sources.length + ' 个参考来源') : '') : '')
    + row((returns.length ? button('returns', id, '返图 ' + returns.length, '查看 ' + returns.length + ' 篇返图') : '')
      + (peers.length ? button('peer', id, '同串 ' + (peers.length + 1), '同串对照，共 ' + (peers.length + 1) + ' 篇作品') : ''));
  if (box._links !== html) {
    box.innerHTML = html;
    box._links = html;
  }
}
