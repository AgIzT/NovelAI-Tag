// 2026 合订本入站时机：只展开一次，不该弹时让路，任何结果都会放行「继续上次」。
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
globalThis.window ??= { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
globalThis.document ??= { querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, documentElement: { classList: { contains: () => false } } };
const { BOUND_DEADLINE, BOUND_SHOWN_KEY, boundCards, cardLayout, createBoundEntry, entryWanted, markShown, readShown } = await import('../site/assets/app/bound-2026.js');

assert.equal(BOUND_DEADLINE, Date.parse('2027-01-01T00:00:00+08:00'));
const user = { id: 'u1', createdAt: BOUND_DEADLINE - 1 };
const WAIT = 60;

async function run({ allow = true, card = { page: 5, works: [] }, account = user, current = true, idle = true, offer = true, delay = 0, drawing = 0 } = {}) {
  store.clear();
  const log = [];
  let release;
  const released = new Promise(done => { release = () => { log.push('release'); done(); }; });
  const entry = { allowed: Promise.resolve(allow), release: () => release() };
  const flow = createBoundEntry(entry, {
    wait: WAIT, idle: () => idle,
    read: async () => {
      log.push('read');
      await new Promise(done => setTimeout(done, delay));
      if (card instanceof Error) throw card;
      return card;
    },
    show: async (shown, { ready, onShow }) => {
      await new Promise(done => setTimeout(done, drawing));
      if (!ready()) return;
      onShow(); log.push(`show ${shown.map(item => item.kind + item.no).join('+')} ${shown[0].name}`); log.push('closed');
    },
  });
  if (offer) void flow.offer({ user: account, name: () => '晚风', current: () => current });
  await released;
  const again = log.length;
  await flow.offer({ user: account, name: () => '晚风', current: () => true });
  return { log: log.slice(0, again).join(','), extra: log.slice(again).filter(item => item !== 'release'), shown: readShown() };
}

const warn = console.warn;
console.warn = () => {};
const [normal, author, denied, none, late, away, busy, failed, slow, stuck, drawn] = await Promise.all([]).then(async () => [
  await run(), await run({ card: { page: 5, works: [8, 9] } }), await run({ allow: false }), await run({ card: null }), await run({ account: { id: 'u2', createdAt: BOUND_DEADLINE } }),
  await run({ current: false }), await run({ idle: false }), await run({ card: new Error('offline') }),
  await run({ delay: WAIT * 2 }), await run({ offer: false }), await run({ drawing: WAIT * 2 }),
]);
console.warn = warn;

assert.equal(normal.log, 'read,show reader5 晚风,closed,release', '卡关掉以后才放行「继续上次」');
assert.deepEqual(normal.shown, ['u1']);
assert.equal(author.log, 'read,show reader5+author8 晚风,closed,release', '投过稿的两张一起展开');
assert.deepEqual(denied, { log: 'read,release', extra: [], shown: [] }, '深链、搜索、新手引导时不弹，也不算看过');
assert.deepEqual(none, { log: 'read,release', extra: [], shown: [] });
assert.deepEqual(late, { log: 'release', extra: [], shown: [] }, '2027 年注册的账号连接口都不问');
assert.deepEqual(away.shown, [], '期间换了账号');
assert.deepEqual(busy.shown, [], '画好时已经在用别的功能');
assert.equal(failed.log, 'read,release');
assert.equal(slow.log, 'read,release', '接口太慢留到下次');
assert.deepEqual(stuck, { log: 'release', extra: [], shown: [] }, '账号查询没有结果也要放行，迟到的结果不再弹');
assert.deepEqual(drawn.shown, [], '画得太久不再打断');

// 进站后才登录：等登录、收藏合并的窗口关了再弹。已经弹过的、窗口一直开着的都不弹。
async function login({ settled = true, seen = false, late = false } = {}) {
  store.clear();
  if (seen) markShown('u1');
  const log = [];
  const flow = createBoundEntry({ allowed: Promise.resolve(false), release: () => log.push('release') }, {
    wait: WAIT, idle: () => true,
    settled: async () => { log.push('wait'); await new Promise(done => setTimeout(done, WAIT * 2)); log.push('closed'); return settled; },
    read: async () => ({ page: 5, works: [] }),
    show: async (shown, { ready, onShow }) => { if (ready()) { onShow(); log.push('show ' + shown[0].no); } },
  });
  flow.skip();
  if (late) await new Promise(done => setTimeout(done, WAIT * 2));
  const account = { user, name: () => '晚风', current: () => true };
  await flow.signedIn(account);
  await flow.signedIn(account);
  return log.filter(item => item !== 'release').join(',');
}
assert.equal(await login(), 'wait,closed,show 5', '登录后弹一次，窗口开多久都不算超时');
assert.equal(await login({ late: true }), 'wait,closed,show 5', '进站很久以后才登录也弹');
assert.equal(await login({ settled: false }), 'wait,closed,wait,closed', '窗口一直没关就留到下次');
assert.equal(await login({ seen: true }), '', '这台设备弹过的不再弹');

const { isBrowseRoute } = await import('../site/assets/app/resume-prompt.js');
for (const route of [{}, { codex: 'suozhang' }, { codex: 'community' }, { codex: 'suozhang', path: ['a'], searchFilters: [] }, { favorites: true }]) {
  assert.equal(isBrowseRoute(route), true, '刷新和书签都算正常进站');
}
for (const route of [{ codex: 'suozhang', entry: 'x' }, { q: 'cat' }, { searchFilters: ['tag:x'] }]) assert.equal(isBrowseRoute(route), false);

store.clear();
assert.equal(entryWanted(user), true);
markShown('u1');
assert.equal(entryWanted(user), false, '同一账号同一设备只展开一次');
assert.equal(entryWanted({ ...user, id: 'u3' }), true, '换一个账号各算各的');
assert.equal(entryWanted({ id: 'x' }), false);
store.clear();
store.set('fadian-bound-2026-shown', '["u1"]');
assert.equal(entryWanted(user), true, '上线头一晚看过的也再展开一次');
store.set(BOUND_SHOWN_KEY, '{broken');
assert.deepEqual(readShown(), []);
for (let i = 0; i < 30; i++) markShown('n' + i);
assert.equal(readShown().length, 20);
assert.doesNotThrow(() => markShown('x', { getItem: () => null, setItem() { throw new Error('quota'); } }));

for (const [w, h, pair] of [[1440, 900, true], [905, 1215, true], [768, 1024, true], [667, 375, true], [375, 667, false], [320, 568, false]]) {
  const one = cardLayout(w, h), two = cardLayout(w, h, 2);
  assert.ok(!one.pair && one.width <= w * .84 + 1 && one.width >= 200, `${w}×${h} → ${one.width}`);
  assert.equal(two.pair, pair, `${w}×${h} 两张${pair ? '并排' : '一次一张'}`);
  assert.ok(two.width >= 200 && (pair ? two.width * 2 + 32 <= w : two.width === one.width), `${w}×${h} → ${two.width}`);
}
const cards = boundCards({ page: 3, works: [6, 7] }, '小满', 10102);
assert.deepEqual(cards, [{ kind: 'reader', no: 3, starred: true, name: '小满', uid: 10102 }, { kind: 'author', no: 6, works: [6, 7], name: '小满', uid: 10102 }]);
assert.deepEqual(boundCards({ page: null, works: [6] }, '小满').map(card => card.kind), ['author']);
assert.equal(boundCards({ page: 3, works: [] }, '晚风')[0].starred, false);
console.log('bound 2026 entry: PASS');
process.exit(0);
