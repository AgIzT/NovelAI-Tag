import { submissionAccountState } from '../app/account-slots.js';
import { communitySource } from '../app/community-codex.js';
import { subscribeContentBlocking } from '../app/content-blocking.js';
import { recordSiteEvent } from '../app/site-analytics.js';
import { ownerRecords } from './owner-records.js';
import { matchReturnWorks } from './return-match.js';
import { visibleReturnWork } from './return-visibility.js';
import { MAX_RETURN_SOURCES } from './submission-limits.js';

export const RETURN_LIMIT = MAX_RETURN_SOURCES;

let localIds;
const catalogs = new WeakSet();

export async function loadReturnCatalog() {
  try {
    const book = await communitySource.load({ checkMeta: true });
    localIds = null;
    catalogs.add(book.entries);
    return book.entries;
  } catch { return []; } // 目录不可用时仍可正常投稿。
}

export function returnCandidates(entries, draft = {}) {
  const book = catalogs.has(entries) ? communitySource.peek() : null;
  if (catalogs.has(entries)) entries = book?.entries;
  if (!entries?.length) return [];
  localIds ??= new Set(ownerRecords().keys());
  return matchReturnWorks(entries, draft, {
    uid: submissionAccountState().user?.uid, owned: localIds, visible: visibleReturnWork, aliases: book?.entryAliases,
  });
}

export function canPrefillReturn(id) {
  const entry = communitySource.peek()?.entries.find(item => item.communityId === id);
  return Boolean(entry && entry.catalogSource !== 'production-public' && visibleReturnWork(entry)
    && (!entry.authorUid || entry.authorUid !== submissionAccountState().user?.uid)
    && !ownerRecords().has(id));
}

export function subscribeReturnChanges(listener) {
  const update = event => {
    if (event?.detail?.likesOnly) return;
    localIds = null;
    listener();
  };
  const events = ['community:detail-access', 'community:updated', 'account:changed', 'community:receipts-changed'];
  for (const event of events) document.addEventListener(event, update);
  const off = subscribeContentBlocking(update);
  return () => {
    for (const event of events) document.removeEventListener(event, update);
    off();
  };
}

// 沿用匿名日汇总和 DNT/GPC。只传固定的选择值，不传来源、稿件、用户或提示词。
export function trackReturnFeedback(choice) {
  recordSiteEvent('community_return', choice);
}
