import { t as uiText } from './ui-language.js';
/* 2026 合订本：入站或登录后自动展开一次，之后从账号面板再看。
   注册那张按注册时间算（北京时间 2026-12-31 24:00 前），投过稿的再有一张作者卡，编号都以账号库为准。卡面与 Vue 都是要展开时才下载。 */
import { closeMask, configureMask, openMask, topInteractionLayer, trapFocus } from './modal.js';
import { toastLoadFailure } from './page-version.js';
import { loadVuePanel } from './vue-panel.js';
import { loadBoundStyles } from './lazy-styles.js';
import { readBoundCard } from './account-client.js';

export const BOUND_DEADLINE = Date.UTC(2026, 11, 31, 16);
// 换掉这个名字，所有人就会再展开一次。2027-01-01 换过：上线头一晚很多人没弹出来。
export const BOUND_SHOWN_KEY = 'fadian-bound-2026-shown-2';
const ENTRY_WAIT_MS = 8000;
const WINDOWS_WAIT_MS = 60_000;
const SHOWN_MAX = 20;

export function readShown(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage.getItem(BOUND_SHOWN_KEY) || '[]');
    return Array.isArray(list) ? list.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

export function markShown(id, storage = globalThis.localStorage) {
  try { storage.setItem(BOUND_SHOWN_KEY, JSON.stringify([...readShown(storage).filter(item => item !== id), id].slice(-SHOWN_MAX))); } catch { /* 存不下时下次再展开一次 */ }
}

// 只有注册时间够格、这台设备还没展开过的账号才去问接口。
export function entryWanted(user, storage) {
  return Boolean(user?.id && user.createdAt > 0 && user.createdAt < BOUND_DEADLINE && !readShown(storage).includes(user.id));
}

// 接口给的位置 → 要展示的卡，注册那张在前。
export function boundCards({ page, works }, name, uid = null) {
  return [
    ...(page ? [{ kind: 'reader', no: page, starred: works.length > 0, name, uid }] : []),
    ...(works.length ? [{ kind: 'author', no: works[0], works, name, uid }] : []),
  ];
}

/* 入站展开：账号恢复和首屏就绪两边都到齐才弹。entry.allowed 由 startup.js 给出（词条链接、搜索、新手引导时为 false）。
   不管弹没弹，最后都调用 entry.release()，让「继续上次」接着出现。
   进站后才登录的走 signedIn：等登录和收藏合并的窗口都关了再弹。 */
export function createBoundEntry(entry, {
  show = showBoundCard, read = readBoundCard, wait = ENTRY_WAIT_MS, idle = pageIdle, settled = windowsClosed,
} = {}) {
  let used = false;
  const release = () => entry?.release?.();
  const skip = () => { if (!used) release(); };
  // 账号查询迟迟没有结果时也要放行，之后才回来的结果留到下次入站。
  if (entry) setTimeout(() => { if (!used) { used = true; release(); } }, wait);
  async function present({ user, name, current }, allowed) {
    const late = new Promise(done => setTimeout(done, wait, 'late'));
    try {
      const [card, open] = await Promise.all([Promise.race([read({ expectedUserId: user.id }), late]), allowed]);
      if (!card || card === 'late' || !open || !current()) return;
      // 网慢时画好卡已经过了很久，用户多半在看别的了，不再打断。
      const started = performance.now(), from = window.scrollY;
      const ready = () => performance.now() - started < wait && current() && idle(from);
      await show(boundCards(card, name(), user.uid), { ready, onShow: () => markShown(user.id) });
    } catch (error) {
      console.warn('[bound] 合订本没能展开，下次入站再试', error);
    }
  }
  return {
    skip,
    async offer(account) {
      if (used) return;
      if (!entry || !entryWanted(account.user)) { skip(); return; }
      used = true;
      await present(account, entry.allowed);
      release();
    },
    async signedIn(account) {
      if (entry && entryWanted(account.user)) await present(account, settled());
    },
  };
}

// 等卡画好时用户可能已经在用了：搜索、开了别的窗口或又翻了一屏，就留到下次。刷新后停在深处不算在翻。
function pageIdle(from) {
  const input = document.getElementById('search');
  return !document.hidden && !topInteractionLayer() && document.activeElement !== input && !input?.value
    && !document.body.matches('.search-mode, .search-filters-open') && Math.abs(window.scrollY - from) < window.innerHeight;
}

// 窗口一直开着（比如登录是为了投稿）就算了，下次入站再弹。
async function windowsClosed() {
  const until = performance.now() + WINDOWS_WAIT_MS;
  while (topInteractionLayer()) {
    if (performance.now() > until) return false;
    await new Promise(done => setTimeout(done, 300));
  }
  return true;
}

let mask, panel, view, active, closed;

function init() {
  mask = document.createElement('div');
  mask.id = 'boundDialog';
  mask.className = 'bound-mask';
  mask.hidden = true;
  mask.innerHTML = '<div class="bound-panel" role="dialog" aria-modal="true" tabindex="-1"></div>';
  panel = mask.firstElementChild;
  document.body.append(mask);
  configureMask(mask, {
    canRestore: () => false,   // 浏览器前进不重开，要看从账号面板进
    onClose() {
      const old = view;
      view = active = null;
      setTimeout(() => old?.unmount(), 250);   // 退场保留最后一帧
      closed?.();
    },
  });
  // 只自动展开一次，怕误触：点空白不关，要点「关闭」。Esc 和浏览器返回照常能关。
  mask.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return trapFocus(event, mask);
    event.preventDefault();
    event.stopPropagation();
    closeMask(mask);
  });
}

// 卡的大小跟着窗口走，上下给按钮留位。手机按宽，矮窗口按高；两张并排会太小时一次只看一张。
export function cardLayout(innerWidth, innerHeight, count = 1) {
  const single = Math.max(200, Math.min(430, innerWidth * .84, (innerHeight - 132) * 5 / 7));
  const half = (innerWidth * .92 - 32) / 2;
  const pair = count > 1 && half >= Math.min(single, 240);
  return { pair, width: Math.round(pair ? Math.min(single, half) : single) };
}

// 先在后台画好再开遮罩。返回的 Promise 在关闭后完成；没能打开时直接完成或抛错。
export async function showBoundCard(cards, { trigger, ready = () => true, onShow } = {}) {
  if (!mask) init();
  if (active) return;
  const job = active = {};
  let mounted;
  try {
    const [module, styled] = await Promise.all([
      loadVuePanel(() => import('../community/generated/bound.js'), 'account'), loadBoundStyles(),
    ]);
    if (!styled) throw new Error('bound styles unavailable');
    const { width, pair } = cardLayout(window.innerWidth, window.innerHeight, cards.length);
    const host = document.createElement('div');
    host.className = 'bound-host';
    host.style.setProperty('--bound-w', width + 'px');
    panel.replaceChildren(host);
    panel.setAttribute('aria-label', uiText('2026 合订本'));
    mounted = module.mountBound(host, { cards, pair, width, close: () => closeMask(mask), failed: saveFailed });
    await mounted.prepared();
    if (active !== job || !ready()) {
      if (active === job) active = null;
      mounted.unmount();
      return;
    }
  } catch (error) {
    if (active === job) active = null;
    mounted?.unmount();
    throw error;
  }
  view = mounted;
  const done = new Promise(resolve => { closed = resolve; });
  openMask(mask, trigger || document.activeElement);
  panel.focus({ preventScroll: true });
  view.play();
  onShow?.();
  await done;
}

function saveFailed(error) {
  console.warn('[bound] 保存图片失败', error);
  void toastLoadFailure(error, uiText('图片没能保存，请重试'));
}

// 账号换了或退出时收起。
export function closeBoundCard() {
  if (view) closeMask(mask);
  else active = null;
}

// 账号面板里的小卡。
export async function boundThumbs(cards) {
  const { isAuthor, loadCardFonts, renderCard } = await import('./bound-card.js');
  await loadCardFonts(cards[0].name);
  return cards.map(card => renderCard(card, { width: 240, scale: .5, tilt: isAuthor(card) ? [-.05, -.02] : [.05, -.05] }));
}
