import { t as uiText } from './ui-language.js';
import { $ } from './utils.js';
import { state } from './state.js';
import { viewNavigation } from './view-navigation.js';
import { yieldToInput } from './view-work.js';
import { isCodexLocked, isEntryAccessBlocked } from './access.js';
import { fetchCodexHead, graftHead, setHeadActions, wholeBook } from './codex-head.js';
import { fetchCodex, codexUpdateFilters, normalizeCodex } from './data.js';
import { COMMUNITY_CODEX_ID, communitySource } from './community-codex.js';
import { prepareCommunityArtists, prepareCommunityHub } from './community-hub.js';
import { hasActiveSearchState } from './search-state.js';
import { pendingSearchFor } from './pending-search.js';
import { captureMasonryAnchor, restoreMasonryAnchor, prepareBookSizes } from './masonry.js';
import { refreshLightboxNavigation } from './lightbox.js';
import { hasActiveSearchRoute } from './router.js';
import { replaceViewBook, replaceBrowseBook, virtualView } from './view-state.js';
import { announceCodexLoaded, finishHeadTiming } from './view-render.js';
import { unavailableCommunityCodex } from './view-refresh.js';
import { requestedUpdateFilter } from './browse-state.js';
import { prepareAccessView, visibleTree, visibleEntryCount } from './access-view.js';
import { renderTree, renderCategoryRail } from './codex-ui.js';
import { startBookStyles, attachArtistStyles, prepareArtistOrder, preparedArtistOrder } from './artist-style.js';
import { renderArtistProfile } from './artist-style-ui.js';
import { introSettled } from './intro.js';
import { pinFeatured } from './featured.js';
import { prepareBlocking } from './content-blocking.js';

/* 直接看整本书时，大书先用开头那几十张出图；指名了词条、目录、搜索、更新批次或要恢复位置的照旧等整本。 */
function canOpenWithHead(meta, options) {
  if (!meta?.id || meta.id === COMMUNITY_CODEX_ID || meta.dataUrl || state.codexCache.has(meta.id)) return false;
  if (options.isCurrent || options.waitForWhole || ['edit-mode', 'local-edition'].some(name => document.body.classList.contains(name))) return false;
  const route = options.urlState;
  return !route || !(route.favorites || route.scope === 'site' || route.entry || route.path?.length || route.pathCode
    || requestedUpdateFilter(route) || hasActiveSearchRoute(route));
}

export async function fetchCodexToShow(meta, signal, options = {}) {
  if (meta.id === COMMUNITY_CODEX_ID) {
    let codex;
    try {
      const request = fetchCodex(meta, communitySource.peek() ? { signal, checkMeta: true } : { signal, force: true });
      prepareCommunityHub();
      codex = await request;
    } catch {
      signal?.throwIfAborted();
      // 第一次进入时同样渲染广场的重试按钮；审核服务恢复后能就地重新取数据。
      return normalizeCodex(unavailableCommunityCodex(), meta);
    }
    // 社区每个作品可有多套长提示词，即使不足千条也要把提取画师移到过渡前。
    const visible = await prepareAccessView(codex, signal) || codex.entries.filter(entry => !isEntryAccessBlocked(entry));
    await prepareBlocking(visible, codex, signal);
    await prepareCommunityArtists(visible, signal);
    return codex;
  }
  let styles;
  if (canOpenWithHead(meta, options)) {
    const head = await fetchCodexHead(meta, {
      signal,
      startWhole: () => {
        styles = startBookStyles(meta, signal);
        return fetchCodex(meta, { signal });
      },
    });
    if (head) return head;
  }
  return fetchCodexForView(meta, { signal, styles });
}

/* 单画师按画风重排（原型）：v5 画师词典要挂画风数据。画风数据（压缩后约 413 KB）和法典数据同时下载，
   两者到齐再渲染，目录不会先出来源再闪成画风；慢线路给足 25 秒超时，避免 6 秒误杀后从画风退回来源。 */
async function fetchCodexForView(meta, { signal, head = null, styles = startBookStyles(meta, signal) } = {}) {
  // 缓存整本命中时只让后台线程先处理，页面整理等开场落幕再做。
  const codex = await fetchCodex(meta, { signal, ready: head ? introSettled : undefined });
  const styleData = await styles;
  // 少了画风资料会退回按来源排，已显示的卡就全换了；当作没读完，稍后重试
  if (head && styles && !styleData) throw new Error(uiText('画风资料没有读到'));
  if (styleData) await attachArtistStyles(codex, { signal });
  signal?.throwIfAborted();
  if (head) {
    await yieldToInput(signal);
    graftHead(head, codex);
    await yieldToInput(signal);
  }
  const visible = await prepareAccessView(codex, signal);
  if (visible) {
    await prepareBlocking(visible, codex, signal);
    await prepareArtistOrder(visible, codex, signal);
    codexUpdateFilters(codex);
  }
  return codex;
}

/* 先记下要做的事，整本到齐还停在这本书上才做。 */
export function whenWholeBook(action) {
  const seq = viewNavigation.seq;
  void wholeBook().then(ready => { if (ready && seq === viewNavigation.seq && !virtualView()) action(); });
}

export function setupBookCompletion({ applyFilter, prepareFilter }) {
  /* 整本到齐：接在开头后面。目录、条数、已显示的卡片和打开着的大图都不动，搜索和目录补上后来的结果。 */
  async function landWholeBook(head, full, isCurrent, signal) {
    let preparedSizes = null;
    if (state.codex === head && !hasActiveSearchState() && !state.activePath.length && !state.updateFilter) {
      const visible = await prepareAccessView(full, signal);
      if (visible && state.codex === head) {
        const order = preparedArtistOrder(visible, full) || visible;
        preparedSizes = await prepareBookSizes(pinFeatured(order, full), signal, full);
        await yieldToInput(signal);
      }
    }
    // 正在换书时等它落地：换成了就不用补，取消了再接着补
    while (viewNavigation.pending) await viewNavigation.pending.settled;
    let prepared;
    let plan;
    do {
      plan = state.searchPlan;
      prepared = state.codex === head && hasActiveSearchState() ? await prepareFilter(full, false, signal) : null;
    } while (isCurrent() && prepared && plan !== state.searchPlan);
    if (!isCurrent() || isCodexLocked(full)) return false;
    if (state.browseCodex === head) replaceBrowseBook(full);
    if (state.codex !== head) return true;
    const anchor = window.scrollY > 0 ? captureMasonryAnchor() : null;
    const directory = () => JSON.stringify([visibleTree(), visibleEntryCount()]);
    const before = directory();
    replaceViewBook(full);
    if (directory() !== before) {
      renderTree();
      renderCategoryRail({ animate: false, reveal: false });
    }
    const onSearchSettled = pendingSearchFor(head);
    applyFilter({ transition: 'blocking', preserveAnchor: true, keepPlaced: true, anchor, prepared, preparedSizes, ...(onSearchSettled && { onSearchSettled }) });
    if (anchor) restoreMasonryAnchor(anchor);
    if (state.lightbox?.entry) {
      refreshLightboxNavigation();
      // 画风接近的画师要整份资料才列得出来
      if ($('#lightbox')?.classList.contains('is-artist')) renderArtistProfile(state.lightbox.entry);
    }
    finishHeadTiming(head, 'full');
    announceCodexLoaded(full);
    return true;
  }

  setHeadActions({
    load: fetchCodexForView,
    land: landWholeBook,
    changed: head => {
      if (state.codex !== head) return;
      if (head._head.status === 'failed') finishHeadTiming(head, 'incomplete');
      applyFilter({ transition: 'blocking', preserveAnchor: true, onSearchSettled: pendingSearchFor(head) });
    },
  });
}
