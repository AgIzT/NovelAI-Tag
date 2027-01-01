import { t as uiText } from './ui-language.js';
import { COMMUNITY_CODEX_ID } from './community-codex.js';

// 同一轮全站加载可能多次补入静态书，复用这次社区快照上的卡片；新快照重新投影。
const searchGroups = new WeakMap();

// 虚拟视图只替换在线来源；其它书保留对象身份，收藏归类仍由主站现有逻辑处理。
export function replaceCommunityEntries(view, community, { isFavorite = () => true } = {}) {
  if (view.id === COMMUNITY_CODEX_ID) return community;
  const entries = (view.view === 'site-search' && searchGroups.get(community)) || community.entries.map(entry => ({
    ...entry, path: [community.title, ...entry.path],
    _srcCodexId: COMMUNITY_CODEX_ID, _srcCodexTitle: community.title, _srcType: 'pack',
    _srcPath: entry.path, _srcAuthor: community.author,
  })).filter(entry => view.view === 'favorites' ? isFavorite(entry) : !entry.returnOnly);
  if (view.view === 'site-search') searchGroups.set(community, entries);
  const notice = community.communityStamp === 'unavailable' ? uiText('社区绘集暂不可用，重新搜索可重试') : community.dataNotice || '';
  const staticComplete = view._staticSearchComplete ?? view._siteSearchComplete ?? true;
  const staticFailures = view._staticFailedSources ?? view._siteSearchFailedSources ?? 0;
  const staticNotice = view._staticSearchNotice ?? view.dataNotice ?? '';
  return {
    ...view,
    ...(view.view === 'site-search' && {
      _staticSearchComplete: staticComplete, _staticFailedSources: staticFailures, _staticSearchNotice: staticNotice,
      _siteSearchComplete: staticComplete && !notice,
      _siteSearchFailedSources: staticFailures + Number(Boolean(notice)),
      dataNotice: [staticNotice, notice].filter(Boolean).join('；'),
    }),
    ...(view.view === 'favorites' && { _missingCommunityIds: null }),
    _communityPending: false,
    communityStamp: community.communityStamp,
    communityContentStamp: community.communityContentStamp || '',
    entries: [...view.entries.filter(entry => entry._srcCodexId !== COMMUNITY_CODEX_ID), ...entries],
    _sourceDirectoryTrees: [
      ...(view._sourceDirectoryTrees || []).filter(source => source.codexId !== COMMUNITY_CODEX_ID),
      { codexId: COMMUNITY_CODEX_ID, tree: community.tree, partial: Boolean(notice), ...(view.view === 'site-search' && { entries }) },
    ],
  };
}
