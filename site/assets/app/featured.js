/* 今日画师：默认进站那本书（v5 画师词典）每天一位画师，放在「全部」视图的第一格并挂小签。
   - 只从花枝鱼来源里选，按词条编号顺序一天一位：FEATURED_START 那天是第一位，走完从头再来。
     按**本地日期**算，同一天所有人同一位；候选为有竖图的常规级，同一画师只算一次。
     与个人的分级开关、屏蔽清单无关——被某人屏蔽了就对他不置顶，不会换成别人。
   - 只挪显示列表，不改 entries：目录树按 entries 顺序现算，挪数据会把那位画师所在的整组顶到目录最前。
   - 规则和 tools/build_opening_slices.py 的开场排期是同一套，改一边必须同改另一边（测试对拍）。
   决策见本地私有文档 docs/decisions/今日画师.md。 */

import { BIRTHDAY_PREVIEW_PARAM, isBirthday } from './birthday.js';
import { artistOf, artistNameOf, specimenSourceKey, styleActive, styleBookEntry } from './artist-style.js';

export const FEATURED_CODEX_ID = 'artist_nai5_personal';
export const FEATURED_SOURCE = '花枝鱼';
/** 轮换起点：这一天（本地日期）是名单第一位。月份从 1 起。 */
export const FEATURED_START = Object.freeze([2026, 11, 28]);
const START_UTC = Date.UTC(FEATURED_START[0], FEATURED_START[1] - 1, FEATURED_START[2]);
const DAY_MS = 86400000;

let memo = { entries: null, day: '', entry: null };

function localDay(date = new Date()) {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/** 本地日期距起点的天数（起点当天为 0，之前为负）；按日历日相减，不受夏令时影响。 */
export function featuredDayIndex(date = new Date()) {
  return Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - START_UTC) / DAY_MS);
}

function isCandidate(entry) {
  return entry?.rating === 'safe'
    && Boolean(entry.image)
    && /^artist:/.test(String(entry.tags || ''))
    && specimenSourceKey(entry) === FEATURED_SOURCE
    && Number(entry.imageHeight) > Number(entry.imageWidth);
}

function entryNumber(entry) {
  const match = /_(\d+)$/.exec(String(entry.id || ''));
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

/** 轮换名单：合格词条按编号排，同一画师（首个 tag）只留编号最小的那张。 */
export function featuredOrder(entries) {
  const seen = new Set();
  return entries.filter(isCandidate)
    .sort((a, b) => entryNumber(a) - entryNumber(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .filter(entry => {
      const key = String(entry.tags || '').split(',')[0].trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** 当天的今日画师词条；不是那本书或池子为空时返回 null。按 entries 引用与日期记忆化。 */
export function todayFeatured(codex) {
  if (codex?.id !== FEATURED_CODEX_ID || !Array.isArray(codex.entries)) return null;
  const now = new Date();
  const day = localDay(now);
  if (memo.entries === codex.entries && memo.day === day) return memo.entry;
  let entry = null;
  if (codex._opening) {
    // 开场轻量包只含前 ~50 条，不能在 50 条上排（否则会选错人，完整数据到达后首卡会跳）。
    // 直接查构建期预算的日期表；超出日期表范围或是旧规则的数据时，宁可等完整数据补齐再置顶。
    const id = codex.openingFeaturedSchedule?.[day];
    if (id) {
      entry = codex.entries.find(item => item.id === id) || codex.openingFeaturedEntries?.[id] || null;
    }
    memo = { entries: codex.entries, day, entry };
    return entry;
  }
  const order = featuredOrder(codex.entries);
  if (order.length) {
    const index = featuredDayIndex(now);
    entry = order[((index % order.length) + order.length) % order.length];
  }
  memo = { entries: codex.entries, day, entry };
  return entry;
}

export function isFeaturedEntry(entry, codex) {
  const featured = todayFeatured(codex);
  if (!entry || !featured) return false;
  if (entry === featured || (entry.id && entry.id === featured.id)) return true;
  const artist = styleActive(codex) ? artistOf(featured) : null;
  return Boolean(artist && artistOf(entry) === artist);
}

/** 把今日画师挪到第 0 位的新数组；不在列表里（被屏蔽、被筛掉）就原样返回。 */
export function pinFeatured(list, codex) {
  const entry = todayFeatured(codex);
  const artist = entry && styleActive(codex) ? artistOf(entry) : null;
  const index = entry ? list.findIndex(item => item === entry || (item.id && item.id === entry.id) || (artist && artistOf(item) === artist)) : -1;
  if (index <= 0) return list;
  const pinned = list.slice();
  const [selected] = pinned.splice(index, 1);
  pinned.unshift(selected);
  return pinned;
}

/** 「artist:xxx」里的名字部分，开场名字行用 */
export function featuredArtistName(entry) {
  const artist = styleActive() ? artistOf(entry) : null;
  const canonical = artist && styleBookEntry(artist.canonicalEntryId);
  if (canonical) return artistNameOf(canonical);
  return String(entry?.tags || '').split(',')[0].trim().replace(/^artist:/, '');
}

/** 直接进站、会落在那本书「全部」视图的访问：路径为根、查询参数为空或只有 c=那本书、没有词条深链。
   开场在数据回来之前就要决定显不显示名字行，只能看地址；数据到了以后再以实际有没有置顶为准。 */
export function isPlainFeaturedVisit() {
  if (!/^\/(index\.html)?$/.test(location.pathname)) return false;
  if (/(^|[#&])entry=/.test(location.hash)) return false;
  let named = false;
  for (const [key, value] of new URLSearchParams(location.search)) {
    if (key === BIRTHDAY_PREVIEW_PARAM) continue;
    if (key !== 'c' || value !== FEATURED_CODEX_ID) return false;
    named = true;
  }
  // 所长生日那几天，不带书名的直接进站落在所长的书上（app.js），不是这本
  return named || !isBirthday();
}
