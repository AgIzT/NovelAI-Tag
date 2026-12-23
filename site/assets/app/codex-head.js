/* 法典的「开头」：大书先读几十张卡的一小份（heads/<书>.json）立刻出图，整本随后在后台补齐。
   tools/build_codex_heads.mjs 按各分级的真实显示顺序切出这一份，并带上整本的目录、条数和更新批次计数，
   所以补齐前后目录、数字和已显示的卡片都不变，后面的词条只往下接。

   未到齐的书带 codex._head，界面据此说明还在加载；到齐后由 app.js 的 land 换成整本。
   本模块不碰列表与目录的渲染，只管读开头、什么时候读整本、失败重试，以及把两份数据接起来。 */

import { state } from './state.js';
import { hasReleaseFile, fetchDataJsonResult } from '../data-source.js';
import { headDataPath } from './initial-codex.js';
import { findCodexMeta, normalizeCodex, releaseMeta } from './data.js';
import { attachHeadStyles, replaceStyleEntries, storedDivision, supportsArtistStyles } from './artist-style.js';
import { FEATURED_CODEX_ID, featuredDayIndex } from './featured.js';
import { isEntryAccessBlocked } from './access.js';

const RETRY_DELAYS = [4000, 15000];
const ATTEMPT_TIMEOUT_MS = 120000;
const FIRST_SCREEN_WAIT_MS = 2000;

export const isHeadCodex = codex => Boolean(codex?._head);

/* 读不到、版本不认识或今日画师排期过期时返回 null，照旧读整本。 */
export async function fetchCodexHead(meta, { signal } = {}) {
  const path = headDataPath(meta.id, storedDivision());
  try {
    if (await hasReleaseFile(path, { signal }) === false) return null;
    const result = await fetchDataJsonResult(path, { signal });
    return codexFromHead(result.data, releaseMeta(meta, result));
  } catch (error) {
    signal?.throwIfAborted();
    console.warn('法典开头不可用，改读整本', error);
    return null;
  }
}

export function codexFromHead(head, meta) {
  if (head?.headSchema !== 1 || head.id !== meta.id || !head.entries?.length || !head.tiers) return null;
  let featured = '';
  let todays = [];
  if (meta.id === FEATURED_CODEX_ID) {
    const ids = head.featured?.days?.[featuredDayIndex() - head.featured.from];
    if (!ids) return null;
    [featured] = ids;
    todays = (head.featuredEntries || []).filter(entry => ids.includes(entry.id));
  }
  const codex = normalizeCodex({ ...head.book, entries: [...head.entries, ...todays] }, meta);
  const extra = todays.map((_, i) => head.entries.length + i);
  const tiers = {};
  for (const [name, tier] of Object.entries(head.tiers)) {
    tiers[name] = { ...tier, entries: [...tier.members, ...extra].map(i => codex.entries[i]) };
  }
  codex._head = { tiers, featured, updates: head.updates || {}, status: 'loading' };
  if (supportsArtistStyles(codex) && !attachHeadStyles(codex, head)) return null;
  return codex;
}

/* 目录、可见条数和锁定数直接用生成时按整本算好的，不拿几十条现数。 */
export function headAccessView(codex, locked) {
  const tier = codex._head.tiers[!state.allowNsfw ? 'safe' : state.allowR18g ? 'r18g' : 'nsfw'];
  if (!tier || locked) return { visible: [], hiddenCount: tier?.hidden || 0, visibleCount: 0, tree: [] };
  return {
    visible: tier.entries.filter(entry => !isEntryAccessBlocked(entry)),
    hiddenCount: tier.hidden, visibleCount: tier.visible, tree: tier.tree,
  };
}

/* 整本里换回已经在用的那几十个词条对象：卡片、大图和多选都按对象认人，换了对象就会重画。 */
export function graftHead(head, full) {
  const kept = new Map(head.entries.map(entry => [entry.id, entry]));
  full.entries = full.entries.map(entry => {
    const shown = kept.get(entry.id);
    if (!shown || shown === entry) return entry;
    const { images } = shown;
    Object.assign(shown, entry);
    if (images.length === entry.images.length) shown.images = images;
    return shown;
  });
  replaceStyleEntries(full, kept);
  return full;
}

/* ---------- 后台补齐 ---------- */

const actions = {
  load: async () => null,      // (meta, { head, signal }) → 整本
  land: async () => false,     // (head, full, isCurrent) → 是否已换上
  changed: () => {},           // 加载中 / 失败之间切换时更新提示
};
let task = null;

export function setHeadActions(next = {}) {
  Object.assign(actions, next);
}

function finish(done, landed) {
  clearTimeout(done.timer);
  if (task === done) task = null;
  done.controller?.abort();
  done.resolve(landed);
}

/* 当前底书换了就跟着换：正在看的（或收藏、全站搜索背后的）是开头，就补它的整本；不是就停掉旧的。 */
export function followHead(codex) {
  const head = isHeadCodex(codex) ? codex : null;
  if ((task?.head || null) === head) return;
  if (task) finish(task, false);
  if (!head) return;
  let resolve;
  const whole = new Promise(done => { resolve = done; });
  const next = { head, whole, resolve, controller: null, timer: 0, running: false, retries: 0 };
  task = next;
  // 进站时整本已由首屏预热在下（first-screen-prewarm.js），这里等首屏的图出来再接手；站内换书则从这时开始下。
  void firstScreenLoaded(() => task !== next || next.running).then(() => { if (task === next) run(next); });
}

/* 用户已经用到整本（搜索、进目录、快滑到底）就不再等首屏。 */
export function hurryHead() {
  if (task && task.head._head.status !== 'failed') run(task);
}

export function retryHead() {
  if (!task) return;
  task.retries = 0;
  setStatus(task, 'loading');
  run(task);
}

/* 整本换上后为 true；换了别的书、或重试后仍失败为 false。没有在补的书立即为 true。 */
export function wholeBook() {
  if (!task) return Promise.resolve(true);
  hurryHead();
  return task.head._head.status === 'failed' ? Promise.resolve(false) : task.whole;
}

function setStatus(current, status) {
  if (current.head._head.status === status) return;
  current.head._head.status = status;
  if (task === current) actions.changed(current.head);
}

async function run(current) {
  if (current.running) return;
  current.running = true;
  clearTimeout(current.timer);
  const controller = new AbortController();
  current.controller = controller;
  const timeout = setTimeout(() => controller.abort(new DOMException('读取整本超时', 'TimeoutError')), ATTEMPT_TIMEOUT_MS);
  try {
    const meta = findCodexMeta(current.head.id) || current.head;
    const full = await actions.load(meta, { head: current.head, signal: controller.signal });
    clearTimeout(timeout);
    if (task !== current) return;
    const landed = await actions.land(current.head, full, () => task === current);
    if (task === current) finish(current, landed);
  } catch (error) {
    if (task !== current) return;
    console.warn('整本法典没有读完', error);
    current.running = false;
    if (current.retries < RETRY_DELAYS.length) {
      current.timer = setTimeout(() => run(current), RETRY_DELAYS[current.retries++]);
      return;
    }
    setStatus(current, 'failed');
    current.resolve(false);
    current.whole = new Promise(done => { current.resolve = done; });
  } finally {
    clearTimeout(timeout);
  }
}

async function firstScreenLoaded(stopped) {
  const deadline = Date.now() + FIRST_SCREEN_WAIT_MS;
  while (Date.now() < deadline && !stopped()) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const waiting = [...document.querySelectorAll('#masonry .card-img')].some(img => {
      if (img.getAttribute('src') && img.complete) return false;
      const box = img.getBoundingClientRect();
      return box.bottom > 0 && box.top < window.innerHeight;
    });
    if (!waiting && document.querySelector('#masonry .card-img')) return;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener?.('online', () => { if (task?.head._head.status === 'failed') retryHead(); });
}
