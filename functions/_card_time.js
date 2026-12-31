// 仅单卡按北京时间计日。全站既有匿名统计继续按 UTC。
const DAY = 86400000;
export const cardDay = now => Math.floor((now + 8 * 3600000) / DAY);
export const firstCardDay = now => cardDay(now) - 89;
export const cardDate = day => new Date(day * DAY).toISOString().slice(0, 10);

export function parseCardDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return null;
  const day = Date.parse(value + 'T00:00:00.000Z') / DAY;
  return Number.isInteger(day) && cardDate(day) === value ? day : null;
}
