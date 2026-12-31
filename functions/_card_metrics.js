import { enabledFlag } from './_engagements.js';
import { cardDay, cardDate, firstCardDay, parseCardDate } from './_card_time.js';
import { publicCardRows } from './_card_catalog.js';
import { validCardKey } from '../site/assets/card-metrics-contract.js';

const PAGE = 500;
const BATCHES_PER_MINUTE = 240;
const ACTIONS_PER_MINUTE = 960;

// 活动开关沿用全站隐私总开关。预览、旧数据协议和非正式域都不能接收单卡数据。
export function cardMode(env, request) {
  if (!enabledFlag(env?.SITE_METRICS_ENABLED) || !enabledFlag(env.CARD_METRICS_ENABLED)
    || typeof env.CARD_DB?.prepare !== 'function' || typeof env.ATLAS_DATA_BUCKET?.get !== 'function'
    || env.ATLAS_DATA_POINTER !== 'v2/current.json') return '';
  const url = new URL(request.url);
  const hosts = String(env.ATLAS_DATA_HOSTS || '').split(',').map(name => name.trim());
  if (url.protocol !== 'https:' || url.port || !hosts.includes(url.hostname)) return '';
  return enabledFlag(env.CARD_STARS_ENABLED) ? 'both' : 'copy';
}

export async function writeCardBatch(env, mode, batch, now) {
  const db = env.CARD_DB;
  const rows = mode === 'both' ? batch.rows
    : batch.rows.filter(row => row[2]).map(([book, entry, copies]) => [book, entry, copies, 0]);
  if (!rows.length) return 204;
  // 先扣全站额度再查 R2，限制无效编号带来的开销。核对失败消耗额度，不会加到卡片上。
  const slot = await db.prepare(
    'INSERT INTO card_window(minute, batches, actions) VALUES (?, 1, ?) '
    + 'ON CONFLICT(minute) DO UPDATE SET batches = batches + 1, actions = actions + excluded.actions '
    + 'WHERE batches < ? AND actions + excluded.actions <= ? RETURNING batches'
  ).bind(Math.floor(now / 60000), batch.actions, BATCHES_PER_MINUTE, ACTIONS_PER_MINUTE).first();
  if (!slot) return 429;
  const allowed = await publicCardRows(env, batch.release, rows);
  if (!allowed.length) return 204;
  // 每批一次原子更新，最多 16 × 5 个绑定值。只存动作合计，无访客维度。
  const day = cardDay(now);
  const values = allowed.map(() => '(?, ?, ?, ?, ?)').join(',');
  const saved = await db.prepare(
    'INSERT INTO card_daily(day, book, entry, copies, adds) VALUES ' + values
    + ' ON CONFLICT(day, book, entry) DO UPDATE SET '
    + 'copies = copies + excluded.copies, adds = adds + excluded.adds'
  ).bind(...allowed.flatMap(row => [day, ...row])).run();
  if (saved.success === false) throw new Error('Card counts unavailable');
  return 204;
}

// 仅由已通过现行只读认证的报告入口调用。按原编号归档，不把原始计数暴露给公开榜。
export async function readCardDay(env, headers, now) {
  const db = env.CARD_DB;
  const first = firstCardDay(now), today = cardDay(now);
  const day = headers.has('x-atlas-day') ? parseCardDate(headers.get('x-atlas-day')) : today;
  const after = headers.get('x-atlas-after');
  const cursor = after === null ? ['', ''] : after.split('/');
  if (day === null || day < first || day > today
    || (after !== null && (cursor.length !== 2 || !validCardKey(...cursor)))) return { error: 'Invalid card report window' };
  const base = { kind: 'card-daily', version: 1, timezone: 'Asia/Shanghai',
    day: cardDate(day), today: cardDate(today), firstDay: cardDate(first) };
  if (!db) return { ...base, available: false };
  try {
    const queries = [db.prepare('SELECT book, entry, copies, adds FROM card_daily '
      + 'WHERE day = ? AND (book, entry) > (?, ?) ORDER BY book, entry LIMIT ?').bind(day, ...cursor, PAGE + 1)];
    if (after === null) queries.push(db.prepare('SELECT count(*) AS cards, coalesce(sum(copies), 0) AS copies, '
      + 'coalesce(sum(adds), 0) AS adds FROM card_daily WHERE day = ?').bind(day));
    const results = await db.batch(queries);
    if (results.some(r => r.success === false)) return { ...base, available: false };
    const all = results[0].results;
    const rows = all.slice(0, PAGE);
    const last = rows.at(-1);
    return { ...base, available: true, rows, totals: results[1]?.results?.[0],
      next: all.length > PAGE ? last.book + '/' + last.entry : null };
  } catch { return { ...base, available: false }; }
}
