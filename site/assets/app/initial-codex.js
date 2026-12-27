/* 进站时首屏落在哪本法典。首书选择（startup.js）与首屏数据预热（first-screen-prewarm.js）共用这一份规则：
   两边不一致时预热会白下一本书，所以只在这里写一次。不读应用状态，也不引入其它模块，
   预热模块在主模块图下完之前就要用它。 */

export function codexMatches(codex, id) {
  if (!codex || !id) return false;
  return codex.id === id || (codex.aliases || []).includes(id);
}

/* 地址里点名的书：根级 /share/<法典>/<词条>，其次是 ?c= / ?codex=。与 router.js 的 readUrlState 同序。 */
export function requestedCodexFromLocation(loc = globalThis.location) {
  const parts = String(loc?.pathname || '').split('/').filter(Boolean);
  if (parts[0] === 'share' && parts.length >= 2) {
    try {
      return decodeURIComponent(parts[1]).trim();
    } catch {
      return String(parts[1] || '').trim();
    }
  }
  const params = new URLSearchParams(String(loc?.search || ''));
  return params.get('c') || params.get('codex') || '';
}

export const STYLE_BOOK_ID = 'artist_nai5_personal';

/* 开头有短暂的独占时间，之后整本也能开始。超时只结束等待，慢到的开头仍有机会先出图。
   文件缺失 / 不可用用 null 表示，只有到期返回 undefined。 */
export async function waitForHead(head, ms = 1800) {
  let timer;
  try {
    return await Promise.race([head, new Promise(resolve => { timer = setTimeout(resolve, ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/* 大书的「开头」数据（codex-head.js）。v5 画师词典按画风和按 post 排的顺序不同，各有一份。 */
export function headDataPath(id, division = '') {
  return `heads/${id}${id === STYLE_BOOK_ID && division === 'post' ? '.post' : ''}.json`;
}

/* 这次进站能不能先用开头：直接看整本书的才行。指名了词条、目录、搜索、收藏或更新批次，
   或刷新前已经滚到下面（要按原位置恢复），都得等整本。 */
export function headFitsVisit(loc = globalThis.location, historyState = null) {
  if (String(loc?.pathname || '').startsWith('/share/') || /(^|[#&])entry=/.test(String(loc?.hash || ''))) return false;
  const params = new URLSearchParams(String(loc?.search || ''));
  if (['q', 'f', 'p', 'path', 'update', 'new', 'entry', 'scope', 'fav', 'view', 'fd'].some(key => params.has(key))) return false;
  return !(Number(historyState?.scrollY) > 0);
}

/* 点名的书、生日书、书目标记的默认书依次优先；首选都不可用时沿用书目顺序。 */
export function pickInitialCodex({ codexes, requested = '', birthdayId = '', isLocked = () => false }) {
  const list = Array.isArray(codexes) ? codexes : [];
  const find = id => (id ? list.find(codex => codexMatches(codex, id)) : undefined);
  const requestedMeta = find(requested);
  if (requestedMeta && !isLocked(requestedMeta)) return requestedMeta;
  const birthdayMeta = find(birthdayId);
  if (birthdayMeta && !isLocked(birthdayMeta)) return birthdayMeta;
  const defaultMeta = list.find(codex => codex?.isDefault === true && !isLocked(codex));
  return defaultMeta || list.find(codex => !isLocked(codex)) || list[0] || null;
}
