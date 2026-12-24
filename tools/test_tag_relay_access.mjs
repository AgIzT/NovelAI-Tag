// 中转站分级门控回归：node tools/test_tag_relay_access.mjs
//
// 这里写的是**行为**断言：搭好 state / DOM 桩，跑真实模块，检查真实产物。
// 不再用正则去比对源码的字面写法——那种断言改个变量名就红、绕过门控却不一定红。
// 文件末尾保留两条静态断言，各自注明了为什么那一条只能静态测。

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  TAG_RELAY_STORAGE_KEY,
  createRelayState,
  normalizeRelayEntry,
  relayEntryAccess,
  normalizeRelayState,
  restoreHistoryAsPlan,
  serializeRelayState,
} from '../site/assets/app/tag-relay-core.js';
import { snapshotEntry, snapshotFragment, snapshotLocked } from '../site/assets/app/tag-relay-snapshot.js';
import { state } from '../site/assets/app/state.js';
import * as v4 from '../site/assets/app/tag-relay-v4.js';

const APP = new URL('../site/assets/app/', import.meta.url);

/* 分级开关（allowNsfw / allowR18g）和法典列表都是**内存**态，模块间共享同一个 state 对象。
   每组测试必须自己还原，否则前一组的撤权会顺手把后面几组染红，红得还与真实缺陷无关。 */
async function withAccess(patch, run) {
  const saved = {
    allowNsfw: state.allowNsfw,
    allowR18g: state.allowR18g,
    codexes: state.codexes,
    codex: state.codex,
  };
  Object.assign(state, {
    allowNsfw: false,
    allowR18g: false,
    codexes: [],
    codex: null,
  }, patch);
  try {
    return await run();
  } finally {
    Object.assign(state, saved);
  }
}

/* ============================================================
   1. snapshotEntry：入库那一刻把分级冻进快照
   ============================================================ */

// 中转站必须与主站 isR18gEntry 使用同一语义：rating / level 与路径任一命中都锁定。
await withAccess({}, () => {
  const base = { id: 'entry-1', title: 'entry', tags: 'tag', path: ['normal'] };
  assert.equal(snapshotEntry({ ...base, rating: 'r18g' }).access.r18g, true);
  assert.equal(snapshotEntry({ ...base, level: 'R18G' }).access.r18g, true);
  assert.equal(snapshotEntry({ ...base, path: ['r18g'] }).access.r18g, true);
  assert.equal(snapshotEntry(base).access.r18g, false);
  for (const name of ['normal', 'under_R18', '限制级', '重口', 'NSFW', 'R18G']) {
    const row = { ...base, path: ['虚拟组', name], _srcPath: [name] };
    const hit = { access: relayEntryAccess(row, row._srcPath) };
    const chip = normalizeRelayEntry({ ...row, path: row._srcPath });
    assert.equal(snapshotLocked(hit), snapshotLocked(chip), '搜索命中数遵循芯片的原始目录分级');
    assert.equal(snapshotLocked(hit), name !== 'normal');
  }
});

/* 冻结的意义全在这里：入库时开关是开着的，之后用户关掉开关，这条**必须**被锁住。
   「当时是解锁状态存进来的」不能变成永久放行。 */
await withAccess({ allowNsfw: true, codexes: [{ id: 'adult-book', nsfw: true }] }, () => {
  const entry = { id: 'e1', title: '成人词条', tags: 'adult-tag', rating: 'r18', _srcCodexId: 'adult-book' };
  const snapshot = snapshotEntry(entry);
  assert.equal(snapshot.access.nsfw, true, '入库时就该把 NSFW 冻进快照，而不是留给日后现算');
  assert.equal(snapshotLocked(snapshot), false, '开关还开着时不该锁');

  state.allowNsfw = false;
  assert.equal(snapshotLocked(snapshot), true, '关掉开关后，早先存进来的这条必须立刻被锁住');
});

/* 整本 NSFW 的标记同样要冻住：法典日后被删掉（findCodexMeta 查不到）也不能因此放行。
   词条自身没有任何 rating，唯一的分级证据就是入库时那本书的 nsfw 标记。 */
await withAccess({ allowNsfw: true, codexes: [{ id: 'adult-book', nsfw: true }] }, () => {
  const snapshot = snapshotEntry({ id: 'e2', title: '无 rating 词条', tags: 'x', _srcCodexId: 'adult-book' });
  assert.equal(snapshot.access.nsfw, true);

  state.codexes = [];          // 法典被删/未加载
  state.allowNsfw = false;
  assert.equal(snapshotLocked(snapshot), true, '整本 NSFW 标记必须随快照冻住，查不到 meta 也要锁');
});

/* ============================================================
   2. snapshotLocked 的 fail-closed
   ============================================================ */

// 首版数据可能完全没有 access。保留下来的 codexId 仍要继承当前整本 NSFW 门控。
await withAccess({ codexes: [{ id: 'legacy-nsfw', nsfw: true }] }, () => {
  assert.equal(snapshotLocked({ codexId: 'legacy-nsfw', access: {} }), true, '没有 access 的首版数据要靠 codexId 回查整本 NSFW 标记');
});

// 已删法典的旧引用没有任何分级证据时，不能因查不到 meta 而 fail-open。
await withAccess({}, () => {
  assert.equal(snapshotLocked({ codexId: 'gone-book', entryId: 'adult', accessKnown: false, access: {} }), true, '查不到 meta 又没有分级证据时必须 fail-closed');
});

/* 自定义块是用户自己敲进去的正文，没有来源可查，被显式豁免于「未知来源一律锁」。
   这是有意的取舍（源码注释写明），锁在这里防止日后被"顺手收紧"成误锁普通块。 */
await withAccess({}, () => {
  assert.equal(snapshotLocked({ kind: 'block', accessKnown: false, access: {} }), false);
  assert.equal(
    snapshotLocked({ kind: 'block', accessKnown: false, access: { nsfw: true } }),
    true,
    '豁免只针对「未知来源」，块自己带了 NSFW 标记照样锁',
  );
});

/* ============================================================
   3. accessKnown 是黏性的：存一轮盘之后仍然是 false
   ------------------------------------------------------------
   这是整份文件最重要的一条回归防线。曾经的写法每次 normalize 都重新推断，
   而 normalize 自己恒写出 access:{nsfw,r18g}，于是 hasAccessEvidence 把自己的
   产物当成了分级证据 —— 存一轮盘，false 就翻回 true，fail-closed 静默失效。
   ============================================================ */

await withAccess({ allowNsfw: true, allowR18g: true }, () => {
  // 无 access、无 rating、无 path 的未知来源
  const seeded = normalizeRelayState({
    version: 2,
    inbox: [{ title: '来路不明', prompt: 'mystery-tag' }],
    plans: [{ id: 'p1', name: 'p1', items: [{ kind: 'entry', title: '来路不明', prompt: 'mystery-tag' }] }],
    activePlanId: 'p1',
  });
  assert.equal(seeded.inbox[0].accessKnown, false, '没有任何分级证据 → accessKnown 必须是 false');
  assert.equal(seeded.plans[0].items[0].accessKnown, false);
  assert.equal(
    snapshotLocked(seeded.inbox[0]),
    true,
    '两个开关全开也要锁：判不出分级的来源一律 fail-closed',
  );
  assert.equal(snapshotLocked(seeded.plans[0].items[0]), true);

  // serialize → parse → normalize：真实的存盘往返（serializeRelayState 自身还会再 normalize 一次）
  const roundTripped = normalizeRelayState(JSON.parse(serializeRelayState(seeded)));
  assert.equal(roundTripped.inbox[0].accessKnown, false, '存一轮盘后 accessKnown 不得翻回 true');
  assert.equal(roundTripped.plans[0].items[0].accessKnown, false);
  assert.equal(snapshotLocked(roundTripped.inbox[0]), true, '存盘往返后仍必须锁住');
  assert.equal(snapshotLocked(roundTripped.plans[0].items[0]), true);

  // 再存两轮，确认不是"只扛得住一次"
  let drifting = roundTripped;
  for (let round = 0; round < 2; round += 1) {
    drifting = normalizeRelayState(JSON.parse(serializeRelayState(drifting)));
    assert.equal(drifting.inbox[0].accessKnown, false, `第 ${round + 2} 轮存盘后仍必须是 false`);
  }
});

/* ============================================================
   4. hasAccessEvidence：到底什么算「有分级证据」
   （私有函数，通过 normalizeRelayEntry 的产物观察）
   ============================================================ */

await withAccess({}, () => {
  const known = source => normalizeRelayEntry(source).accessKnown;

  // —— 没有证据 ——
  assert.equal(known({ title: 't', prompt: 'p' }), false, '只有标题和正文 → 无证据');
  assert.equal(known({ title: 't', path: [] }), false, '空路径不是证据');
  assert.equal(known({ title: 't', rating: null }), false, 'null 字段等于没写');
  assert.equal(known({ title: 't', access: {} }), false, '空 access 对象不是证据');

  // —— 有证据 ——
  assert.equal(known({ path: ['角色'] }), true, '有分类路径就能按主站规则推断');
  assert.equal(known({ rating: 'safe' }), true, '写了 rating（哪怕是安全级）就是证据');
  assert.equal(known({ rating: '' }), true, '字段存在即视为证据：真实词条的 rating 常为空串，全锁会误伤普通条目');
  assert.equal(known({ level: 'r18' }), true);
  assert.equal(known({ access: { nsfw: false } }), true, '显式写了 access.nsfw=false 也是一次明确判定');
  assert.equal(known({ access: { r18g: false } }), true);
  assert.equal(known({ nsfw: false }), true);
  assert.equal(known({ sourceR18g: true }), true);

  // —— 黏性：显式的 accessKnown 是最终答案 ——
  assert.equal(
    known({ accessKnown: false, path: ['r18'], rating: 'r18' }),
    false,
    '显式 false 必须压过一切推断，否则 fail-closed 会被自己的产物解开',
  );
  assert.equal(known({ accessKnown: true, title: 't' }), true, '显式 true 不需要证据');
  assert.equal(known({ accessKnown: 'yes' }), false, '=== true 严格判定：非布尔真值不算已知');
  assert.equal(known({ accessKnown: 1 }), false);
});

/* ============================================================
   5. inferredAccess 的关键字表
   ============================================================ */

await withAccess({}, () => {
  const access = source => normalizeRelayEntry(source).access;

  assert.deepEqual(access({ path: ['nsfw'] }), { nsfw: true, r18g: false });
  assert.deepEqual(access({ path: ['R18'] }), { nsfw: true, r18g: false }, '大小写无关');
  assert.deepEqual(access({ path: ['限制级'] }), { nsfw: true, r18g: false });
  assert.deepEqual(access({ path: ['成人 / R18 分区'] }), { nsfw: true, r18g: false }, '子串命中即可');
  assert.deepEqual(access({ path: ['r18g'] }), { nsfw: true, r18g: true }, 'r18g 里含 r18，两个都命中');
  /* r18g 一律连带抬起 nsfw：r18g 本身就是成人内容，只标 r18g 不标 nsfw 是自相矛盾的状态。
     上面每一条 r18g 用例本来就是 {nsfw:true, r18g:true}（"r18g" 里含 "r18"、rating 也在 nsfw 表里），
     只有「重口」这条路径过去是例外。原先它不漏门，靠的是 ui.js 那句
     `state.allowR18g = Boolean(on) && state.allowNsfw` ——一条跨文件、无断言的隐式不变式；
     现在改由 normalizeAccess 自己保证，谁直接从 storage 恢复 allowR18g 都不会漏。 */
  assert.deepEqual(access({ path: ['重口'] }), { nsfw: true, r18g: true });
  assert.deepEqual(access({ path: ['风景'] }), { nsfw: false, r18g: false });

  assert.deepEqual(access({ rating: 'restricted' }), { nsfw: true, r18g: false });
  assert.deepEqual(access({ rating: 'r18' }), { nsfw: true, r18g: false });
  assert.deepEqual(access({ rating: 'nsfw' }), { nsfw: true, r18g: false });
  assert.deepEqual(access({ rating: 'r18g' }), { nsfw: true, r18g: true });
  assert.deepEqual(access({ level: 'R18G' }), { nsfw: true, r18g: true }, 'level 是 rating 的同义字段');
  assert.deepEqual(access({ rating: 'safe' }), { nsfw: false, r18g: false });

  // 推断出来的分级必须真的能锁住东西，而不是只写在字段里
  state.allowR18g = false;
  state.allowNsfw = true;
  assert.equal(snapshotLocked(normalizeRelayEntry({ path: ['重口'] })), true);
  assert.equal(snapshotLocked(normalizeRelayEntry({ path: ['风景'] })), false);
});

/* ============================================================
   6. 历史记录的 snapshotComplete：能不能独立核验权限
   ============================================================ */

await withAccess({}, () => {
  const full = { kind: 'entry', title: 'a', prompt: 'a-tag', access: { nsfw: false, r18g: false } };
  const complete = record => normalizeRelayState({
    version: 2,
    plans: [{ id: 'p', name: 'p', items: [] }],
    activePlanId: 'p',
    history: [record],
  }).history[0].snapshotComplete;

  assert.equal(
    complete({ id: 'h1', snapshotComplete: true, positive: 'a-tag', plan: { id: 'p1', name: 'p1', items: [full] } }),
    true,
  );
  /* 空正文的词条块**不再**让整条记录降级。以前会——于是一条空块能让整条复制历史
     永久不可恢复（「再次复制」「恢复为方案」全消失），界面还谎称是权限问题。 */
  assert.equal(
    complete({
      id: 'h2',
      snapshotComplete: true,
      positive: 'a-tag',
      plan: { id: 'p2', name: 'p2', items: [full, { kind: 'entry', title: '空块', prompt: '', access: { nsfw: false, r18g: false } }] },
    }),
    true,
    '空正文不是权限问题，不该让整条历史永久锁死',
  );
  assert.equal(
    complete({ id: 'h3', snapshotComplete: true, positive: 'a-tag', plan: { id: 'p3', name: 'p3', items: [{ kind: 'entry', title: 'b', prompt: 'b-tag' }] } }),
    false,
    '有一项缺 access 布尔 → 无法独立核验权限',
  );
  assert.equal(
    complete({ id: 'h4', snapshotComplete: true, positive: 'a-tag', plan: { id: 'p4', name: 'p4', items: [{ ...full, access: { nsfw: true } }] } }),
    false,
    'access 缺 r18g 一半也不算完整',
  );
  assert.equal(
    complete({ id: 'h5', positive: 'a-tag', plan: { id: 'p5', name: 'p5', items: [full] } }),
    false,
    '没有显式 snapshotComplete 标记的旧记录一律不认',
  );
});

/* ============================================================
   7. restoreHistoryAsPlan 的 isLocked 谓词
   ------------------------------------------------------------
   core 不许 import state/access（它要能零 DOM 直测），所以谓词由调用方注入；
   真正的不变式在 core 里兜：任一条目命中就整条拒绝，绝不放一半内容进新方案。
   ============================================================ */

await withAccess({}, () => {
  const items = [
    { kind: 'block', id: 'i1', title: '普通块', prompt: 'sunlight', access: { nsfw: false, r18g: false } },
    { kind: 'entry', id: 'i2', title: '成人词条', prompt: 'adult-tag', access: { nsfw: true, r18g: false }, accessKnown: true },
  ];
  const seed = () => normalizeRelayState({
    version: 2,
    plans: [{ id: 'p', name: 'p', items: [] }],
    activePlanId: 'p',
    history: [{
      id: 'h-ok',
      label: '记录',
      snapshotComplete: true,
      positive: 'sunlight, adult-tag',
      plan: { id: 'src', name: '源方案', items },
    }],
  });

  // 命中即整条拒绝
  const blocked = seed();
  assert.equal(
    restoreHistoryAsPlan(blocked, 'h-ok', { isLocked: item => item.title === '成人词条' }),
    null,
    '谓词命中任一条目就必须整条拒绝恢复',
  );
  assert.equal(blocked.plans.length, 1, '拒绝时不得留下半份新方案');
  assert.equal(blocked.activePlanId, 'p', '拒绝时不得切换活动方案');

  // 谓词对第一项命中同样整条拒绝（不是只看最后一项）
  const blockedFirst = seed();
  assert.equal(
    restoreHistoryAsPlan(blockedFirst, 'h-ok', { isLocked: item => item.title === '普通块' }),
    null,
    '命中的是第一项也一样整条拒绝',
  );
  assert.equal(blockedFirst.plans.length, 1);

  // 不命中即放行
  const allowed = seed();
  const restored = restoreHistoryAsPlan(allowed, 'h-ok', { isLocked: () => false });
  assert.ok(restored, '没有任何条目被锁时必须能恢复');
  assert.equal(allowed.plans.length, 2);
  assert.equal(allowed.activePlanId, restored.id);
  assert.deepEqual(restored.items.map(item => item.title), ['普通块', '成人词条']);

  // 不传谓词时保持原行为（调用方自己负责）
  const bare = seed();
  assert.ok(restoreHistoryAsPlan(bare, 'h-ok'));

  // 谓词再宽松也救不了缺快照的旧记录
  const stale = normalizeRelayState({
    version: 2,
    plans: [{ id: 'p', name: 'p', items: [] }],
    activePlanId: 'p',
    history: [{ id: 'h-stale', positive: 'legacy', plan: { id: 'x', name: 'x', items } }],
  });
  assert.equal(
    restoreHistoryAsPlan(stale, 'h-stale', { isLocked: () => false }),
    null,
    'snapshotComplete 不成立时，谓词再宽松也不许恢复',
  );
});

// v4 存储往返不能丢掉冻结的分级，也不能把未知来源变成已知。
await withAccess({ allowNsfw: true, allowR18g: true }, () => {
  let saved = v4.normalizeRelayState({ version: 3, plans: [{ id: 'v4-access', items: [
    { kind: 'entry', title: '未知来源', prompt: 'unknown-body', accessKnown: false },
    { kind: 'entry', title: '成人来源', prompt: 'adult-body', access: { nsfw: true, r18g: false }, accessKnown: true },
  ] }], activePlanId: 'v4-access' });
  for (let round = 0; round < 3; round++) {
    saved = v4.normalizeRelayState(JSON.parse(v4.serializeRelayState(saved)));
    const folds = v4.planFolds(saved.plans[0]);
    assert.equal(folds.find(fold => fold.title === '未知来源').accessKnown, false);
    assert.equal(snapshotLocked(folds.find(fold => fold.title === '未知来源')), true);
    assert.deepEqual(folds.find(fold => fold.title === '成人来源').access, { nsfw: true, r18g: false });
  }
  state.allowNsfw = false;
  assert.equal(v4.compilePlan(saved, { isLocked: snapshotLocked }).positive, '', 'v4 编译同样遵循撤权与未知来源门控');
});

/* ============================================================
   8. 侧栏「编排」分区：混合方案编译 + 复制历史三分支
   ------------------------------------------------------------
   safePlan / historyLockReason 都是 tag-relay-compose.js 的私有函数，只能连着
   真实 DOM 一起驱动。这里搭一套按选择器惰性生成节点的假 DOM：新增 ref 不会让
   桩崩掉，断言只看用户真能看到的产物（输出框文本、历史卡片有没有可用按钮）。
   ============================================================ */

function fakeClassList() {
  const values = new Set();
  return {
    add: (...names) => names.forEach(name => values.add(name)),
    remove: (...names) => names.forEach(name => values.delete(name)),
    contains: name => values.has(name),
    toggle(name, force) {
      const on = force === undefined ? !values.has(name) : Boolean(force);
      if (on) values.add(name);
      else values.delete(name);
      return on;
    },
  };
}

function fakeElement(tag = 'div') {
  const styleValues = new Map();
  let ownText = '';
  const matches = (element, selector) => {
    if (selector.startsWith('#')) return element.id === selector.slice(1);
    if (selector.startsWith('.')) return element.className.split(/\s+/).includes(selector.slice(1)) || element.classList.contains(selector.slice(1));
    const attr = selector.match(/^\[([\w-]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
    if (attr) {
      const key = attr[1].replace(/^data-/, '').replace(/-([a-z])/g, (_, char) => char.toUpperCase());
      const value = attr[1].startsWith('data-') ? element.dataset[key] : element.getAttribute(attr[1]);
      return attr[2] === undefined ? value != null : value === attr[2];
    }
    return element.tagName === selector.toUpperCase();
  };
  const node = {
    nodeType: tag === '#fragment' ? 11 : 1,
    tagName: String(tag).toUpperCase(),
    children: [],
    parentNode: null,
    get childNodes() { return node.children; },
    get firstChild() { return node.children[0] || null; },
    get firstElementChild() { return node.children[0] || null; },
    get lastElementChild() { return node.children.at(-1) || null; },
    listeners: new Map(),
    dataset: {},
    style: {
      setProperty(name, value) { styleValues.set(name, String(value)); },
      getPropertyValue(name) { return styleValues.get(name) || ''; },
    },
    attrs: new Map(),
    classList: fakeClassList(),
    className: '',
    get textContent() { return ownText + node.children.map(child => child.textContent || '').join(''); },
    set textContent(value) { node.replaceChildren(); ownText = String(value); },
    value: '',
    title: '',
    type: '',
    dateTime: '',
    hidden: false,
    disabled: false,
    draggable: false,
    tabIndex: 0,
    isConnected: true,
    offsetWidth: 1,
    offsetHeight: 50,
    scrollHeight: 50,
    scrollTop: 0,
    selectionStart: 0,
    selectionEnd: 0,
    selectionDirection: 'none',
    offsetParent: {},
    addEventListener(type, listener) {
      node.listeners.set(type, [...(node.listeners.get(type) || []), listener]);
    },
    removeEventListener() {},
    /* 一屏化之后 setupRelayCompose 会 root.closest('.tag-relay-rail')：方案选择在栏头、
       编辑器与成品是栏级浮层，ref 的作用域得放宽到整条栏。这个假 DOM 是「按选择器惰性生成」
       的单层结构，没有真的父链，所以直接把自己当成那条栏返回——本测试只关心能不能查到节点。 */
    closest(selector) {
      if (String(selector).includes('tag-relay-rail')) return node;
      return matches(node, selector) ? node : node.parentNode?.closest(selector) || null;
    },
    fire(type, event = {}) {
      const listeners = [...(node.listeners.get(type) || []), ...(typeof node['on' + type] === 'function' ? [node['on' + type]] : [])];
      for (const listener of listeners) {
        listener({ type, target: node, currentTarget: node, preventDefault() {}, stopPropagation() {}, ...event });
      }
    },
    setAttribute(name, value) { node.attrs.set(name, String(value)); },
    getAttribute(name) { return node.attrs.has(name) ? node.attrs.get(name) : null; },
    removeAttribute(name) { node.attrs.delete(name); },
    append(...nodes) { nodes.forEach(child => node.appendChild(child)); },
    before(...nodes) { nodes.forEach(child => node.parentNode?.insertBefore(child, node)); },
    appendChild(child) { return node.insertBefore(child, null); },
    insertBefore(child, reference) {
      if (child?.nodeType === 11) { [...child.children].forEach(part => node.insertBefore(part, reference)); return child; }
      if (typeof child === 'string') child = { nodeType: 3, textContent: child, parentNode: null, contains(other) { return this === other; } };
      if (child.parentNode) child.parentNode.children.splice(child.parentNode.children.indexOf(child), 1);
      child.parentNode = node;
      const at = reference ? node.children.indexOf(reference) : node.children.length;
      assert.ok(at >= 0, 'insertBefore 的 reference 必须是直接子节点');
      node.children.splice(at, 0, child);
      return child;
    },
    replaceChildren(...nodes) { ownText = ''; node.children.forEach(child => { child.parentNode = null; }); node.children = []; node.append(...nodes); },
    remove() { if (node.parentNode) node.parentNode.children.splice(node.parentNode.children.indexOf(node), 1); node.parentNode = null; },
    cloneNode() {
      const clone = fakeElement(tag);
      clone.className = node.className;
      clone.textContent = node.textContent;
      return clone;
    },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 50, x: 0, y: 0 }; },
    contains(other) { return other === node || node.children.some(child => child.contains?.(other)); },
    focus() { if (globalThis.document) globalThis.document.activeElement = node; },
    click() { if (!node.disabled) node.fire('click'); },
    select() { node.setSelectionRange(0, node.value.length); },
    setSelectionRange(start, end, direction = 'none') { node.selectionStart = start; node.selectionEnd = end; node.selectionDirection = direction; },
    querySelector(selector) { return node.querySelectorAll(selector)[0] || null; },
    querySelectorAll(selector) { return elementsIn(node, child => child !== node && child.nodeType === 1 && selector.split(',').some(part => matches(child, part.trim()))); },
  };
  return node;
}

/* 卡片内所有可见文字（含子节点），断言「锁住的内容一个字都不许露出来」时用。 */
function visibleText(node) {
  if (!node) return '';
  return [node.textContent || '', ...(node.children || []).map(visibleText)].join(' ');
}

function buttonsIn(node) {
  if (!node) return [];
  const own = node.tagName === 'BUTTON' ? [node.textContent] : [];
  return [...own, ...(node.children || []).flatMap(buttonsIn)];
}

function elementsIn(node, predicate) {
  if (!node) return [];
  const own = predicate(node) ? [node] : [];
  return [...own, ...(node.children || []).flatMap(child => elementsIn(child, predicate))];
}

async function fireAsync(node, type, event = {}) {
  const base = {
    type,
    target: node,
    currentTarget: node,
    preventDefault() {},
    stopPropagation() {},
    ...event,
  };
  const listeners = [...(node.listeners.get(type) || []), ...(typeof node['on' + type] === 'function' ? [node['on' + type]] : [])];
  await Promise.all(listeners.map(listener => listener(base)));
}

const savedGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  localStorage: globalThis.localStorage,
  HTMLElement: globalThis.HTMLElement,
  requestAnimationFrame: globalThis.requestAnimationFrame,
  cancelAnimationFrame: globalThis.cancelAnimationFrame,
  ResizeObserver: globalThis.ResizeObserver,
  fetch: globalThis.fetch,
};
const installedTestNavigator = !globalThis.navigator;
if (installedTestNavigator) {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
}
const testNavigator = globalThis.navigator;
const savedNavigatorLocks = Object.getOwnPropertyDescriptor(testNavigator, 'locks');
const savedNavigatorClipboard = Object.getOwnPropertyDescriptor(testNavigator, 'clipboard');
const clipboardWrites = [];
const storage = new Map();
const pool = new Map();
const relayShell = fakeElement('aside');
const relayRoot = fakeElement('section');
const initiallyHidden = new Set([
  '#relayPlanList', '#relayPlanMenu', '#relayCopyHistory', '#relayInspector',
  '#relayOutputBoxes', '#relayInlineAction', '#relayBlockBar',
]);
relayShell.querySelector = selector => {
  const mounted = [...pool.values()].flatMap(node => elementsIn(node, child => '#' + child.id === selector))[0];
  if (mounted) return mounted;
  if (!pool.has(selector)) {
    const node = fakeElement('div');
    node.id = selector.startsWith('#') ? selector.slice(1) : '';
    node.hidden = initiallyHidden.has(selector);
    if (selector === '#relayPlanList') {
      node.querySelectorAll = query => query === '[role="option"]'
        ? node.children.filter(child => child.getAttribute?.('role') === 'option')
        : [];
    }
    pool.set(selector, node);
  }
  return pool.get(selector);
};
relayRoot.closest = selector => (String(selector).includes('tag-relay-rail') ? relayShell : null);
const formatGroup = fakeElement('div');
const joinGroup = fakeElement('div');
const segmentButton = (key, value, checked, group) => {
  const button = fakeElement('button');
  button.dataset[key] = value;
  button.setAttribute('aria-checked', String(checked));
  button.closest = selector => (String(selector).includes('tag-relay-segment') ? group : null);
  return button;
};
const formatButtons = [
  segmentButton('format', 'nai', true, formatGroup),
  segmentButton('format', 'sd', false, formatGroup),
  segmentButton('format', 'plain', false, formatGroup),
];
const joinButtons = [
  segmentButton('join', 'comma', true, joinGroup),
  segmentButton('join', 'newline', false, joinGroup),
];
relayShell.querySelectorAll = selector => {
  if (selector === '[data-format]') return formatButtons;
  if (selector === '[data-join]') return joinButtons;
  return [];
};
/* footer 是 compose section 的兄弟：root 内查不到分段控件，整条 rail 才查得到。
   这正是 2026-08-20 一屏化后格式/连接失效的真实 DOM 形状。 */
relayRoot.querySelectorAll = () => [];
const ref = selector => relayShell.querySelector(selector);

globalThis.HTMLElement = class HTMLElement {};
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  innerWidth: 1200,
  innerHeight: 800,
  performance,
};
globalThis.requestAnimationFrame = callback => { callback(); return 1; };
globalThis.cancelAnimationFrame = () => {};
globalThis.ResizeObserver = class ResizeObserver { observe() {} disconnect() {} };
// 权限行为测试不依赖真实网络；空词表也避免迟到响应在 DOM 清理后重绘。
globalThis.fetch = async () => new Response(JSON.stringify({ version: 1, tags: {}, shards: [] }), { status: 200 });
Object.defineProperty(testNavigator, 'locks', {
  configurable: true,
  value: {
    request: async (_name, _options, callback) => {
      /* 强制事务晚于 dragend 执行，稳定复现浏览器 Web Locks 下的事件竞态。 */
      await Promise.resolve();
      return callback();
    },
  },
});
// 保留 compose → copyText → writeClipboardText 的真实导入链，只替换系统剪贴板边界。
Object.defineProperty(testNavigator, 'clipboard', {
  configurable: true,
  value: { writeText: async text => { clipboardWrites.push(text); } },
});
globalThis.localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => { storage.set(key, String(value)); },
  removeItem: key => { storage.delete(key); },
};
globalThis.document = {
  activeElement: null,
  body: fakeElement('body'),
  documentElement: fakeElement('html'),
  addEventListener() {},
  removeEventListener() {},
  createElement: tag => fakeElement(tag),
  createElementNS: (_namespace, tag) => fakeElement(tag),
  createDocumentFragment: () => fakeElement('#fragment'),
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: () => null,
};

try {
  const LOCKED_ITEM = {
    kind: 'entry',
    id: 'locked-1',
    title: '成人词条',
    prompt: 'adult-positive',
    negative: 'adult-negative',
    rating: 'r18',
    codexId: 'c1',
    entryId: 'x1',
    image: 'https://example.invalid/private-adult-source.png',
    access: { nsfw: true, r18g: false },
    accessKnown: true,
  };
  const PLAIN_ITEM = {
    kind: 'block',
    id: 'plain-1',
    title: '普通块',
    prompt: '{sunlight}',
    negative: 'blurry',
    weight: 1.2,
    access: { nsfw: false, r18g: false },
  };

  storage.set(TAG_RELAY_STORAGE_KEY, JSON.stringify(normalizeRelayState({
    version: 2,
    inbox: [],
    plans: [{ id: 'plan-1', name: '混合方案', items: [PLAIN_ITEM, LOCKED_ITEM] }],
    activePlanId: 'plan-1',
    history: [
      {
        id: 'h-usable',
        label: '可用记录',
        snapshotComplete: true,
        channel: 'positive',
        positive: 'sunlight',
        plan: { id: 'sp1', name: '普通方案', items: [PLAIN_ITEM] },
      },
      {
        id: 'h-locked',
        label: '含锁定内容',
        snapshotComplete: true,
        channel: 'positive',
        positive: 'adult-positive',
        plan: { id: 'sp2', name: '成人方案', items: [LOCKED_ITEM] },
      },
      {
        // 有输出、方案却是空的：无法证明这段输出来自哪些权限范围
        id: 'h-empty-items',
        label: '空方案记录',
        snapshotComplete: true,
        channel: 'positive',
        positive: 'orphan-output',
        plan: { id: 'sp3', name: '空方案', items: [] },
      },
      {
        // 条目缺 access 布尔：normalizeHistoryRecord 会把 snapshotComplete 打回 false
        id: 'h-no-access',
        label: '旧版记录',
        snapshotComplete: true,
        channel: 'positive',
        positive: 'legacy-output',
        plan: { id: 'sp4', name: '旧方案', items: [{ kind: 'entry', title: '旧条目', prompt: 'legacy-output' }] },
      },
    ],
  })));

  const compose = await import('../site/assets/app/tag-relay-compose.js');

  await withAccess({}, async () => {
    const view = compose.setupRelayCompose(relayRoot);

    await view.ready;
    const lane = ref('#relayPlanLane');
    const inputs = () => elementsIn(lane, node => node.tagName === 'TEXTAREA');
    const allMarkup = () => elementsIn(lane, () => true).map(node => [
      node.textContent, node.value, node.title, node.src, node.href,
      ...[...(node.attrs?.values() || [])],
    ].filter(Boolean).join(' ')).join(' ');
    assert.equal(inputs().length, 2, '正负通道保留各自的原生 textarea');
    assert.doesNotMatch(allMarkup(), /成人词条|adult-positive|adult-negative|private-adult-source/, '撤权时镜像、textarea 与可访问属性都不含锁定标题、正文或图片');
    assert.equal(elementsIn(lane, node => node.tagName === 'IMG').length, 0, '锁定来源图片不能进入 DOM');

    /* —— 混合方案编译：受限块的 tag 一个字都不许进成品 —— */
    assert.equal(ref('#relayPositiveOutput').value, '1.2::{sunlight}::');
    assert.equal(ref('#relayNegativeOutput').value, '1.2::blurry::');
    assert.doesNotMatch(ref('#relayPositiveOutput').value, /adult-positive/);
    assert.doesNotMatch(ref('#relayNegativeOutput').value, /adult-negative/, '负向通道同样要摘掉受限块');
    assert.equal(ref('#relayCopyPositive').disabled, false);

    /* 三个复制按钮必须走到剪贴板，并按实际通道保存成品记录。
       不向 compose 注入 v4 导出，才能捕获生产 import 漏项。 */
    const copiedRecords = [];
    const positive = '1.2::{sunlight}::', negative = '1.2::blurry::';
    for (const [id, channel, expectedPositive, expectedNegative, text] of [
      ['#relayCopyPositive', 'positive', positive, '', positive],
      ['#relayCopyNegative', 'negative', '', negative, negative],
      ['#relayCopyAll', 'both', positive, negative, `${positive}\n\nNegative:\n${negative}`],
    ]) {
      const beforeHistory = JSON.parse(storage.get(v4.TAG_RELAY_STORAGE_KEY)).history.length;
      const beforeWrites = clipboardWrites.length;
      assert.equal(ref(id).disabled, false, `${id} 有可复制内容时应启用`);
      await fireAsync(ref(id), 'click');
      assert.deepEqual(clipboardWrites.slice(beforeWrites), [text], `${id} 只写入本通道成品一次`);
      const saved = JSON.parse(storage.get(v4.TAG_RELAY_STORAGE_KEY));
      assert.equal(saved.history.length, beforeHistory + 1, `${id} 成功后保存一条成品记录`);
      const record = saved.history[0];
      assert.equal(record.channel, channel);
      assert.equal(record.positive, expectedPositive);
      assert.equal(record.negative, expectedNegative);
      assert.equal(record.snapshotComplete, true);
      assert.doesNotMatch(JSON.stringify(record), /adult-positive|adult-negative|private-adult-source|成人词条/,
        '复制成品及其快照不能携带被锁定的来源');
      for (const omitted of ['positive', 'negative'].filter(value => channel !== 'both' && value !== channel)) {
        assert.deepEqual(record.plan[omitted], { text: '', folds: {} }, '未复制通道不得夹带到成品快照');
      }
      copiedRecords.push({ id: record.id, text });
    }

    // 开关打开后同一方案要能编出完整成品，证明锁定没有永久删除数据。
    state.allowNsfw = true;
    compose.refreshComposeAccess();
    view.render();
    assert.equal(ref('#relayPositiveOutput').value, '1.2::{sunlight}::, adult-positive');
    assert.equal(ref('#relayNegativeOutput').value, '1.2::blurry::, adult-negative');
    assert.match(allMarkup(), /成人词条/);
    const mirrorImages = [...lane.querySelectorAll('.relay-editor-mirror')]
      .flatMap(mirror => [...mirror.querySelectorAll('.pic')].filter(node => node.tagName === 'IMG'));
    const stripImages = [...lane.querySelectorAll('.relay-pics')]
      .flatMap(pics => [...pics.querySelectorAll('.relay-pic-img')].filter(node => node.tagName === 'IMG'));
    assert.equal(mirrorImages.length, 0, '编辑区正文不再重复渲染 11px 微缩图，例图统一由上方例图条展示');
    assert.equal(stripImages.length, 1, '解锁后例图条来源图片恢复，锁定断言不能靠永久隐藏图片通过');

    /* —— footer 分段控件：真实 scope + 三种格式 + 两种连接 —— */
    const naiOutput = ref('#relayPositiveOutput').value;
    formatButtons[1].fire('click');
    const sdOutput = ref('#relayPositiveOutput').value;
    formatButtons[2].fire('click');
    const plainOutput = ref('#relayPositiveOutput').value;
    assert.equal(new Set([naiOutput, sdOutput, plainOutput]).size, 3, 'NAI / SD / 纯文本必须产出三种不同语法');
    assert.equal(formatButtons[2].getAttribute('aria-checked'), 'true');
    joinButtons[1].fire('click');
    assert.match(ref('#relayPositiveOutput').value, /,\n/, '逗号换行必须真的改变输出连接符');
    assert.equal(joinButtons[1].getAttribute('aria-checked'), 'true');
    formatButtons[0].fire('click');
    joinButtons[0].fire('click');

    /* —— 方案选择器：可见按钮 + listbox 同步开合，Escape 归还焦点 —— */
    const planPicker = ref('#relayPlanPickerBtn');
    const planList = ref('#relayPlanList');
    assert.equal(planList.hidden, true);
    planPicker.fire('click');
    assert.equal(planList.hidden, false);
    assert.equal(planPicker.getAttribute('aria-expanded'), 'true');
    planList.fire('keydown', { key: 'Escape' });
    assert.equal(planList.hidden, true);
    assert.equal(planPicker.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, planPicker, 'Escape 关闭方案列表后要把焦点还给触发按钮');

    /* —— 撤权后连隐藏通道与原生剪贴板都必须滤掉来源 —— */
    state.allowNsfw = false;
    compose.refreshComposeAccess();
    view.render();
    assert.doesNotMatch(allMarkup(), /成人词条|adult-positive|adult-negative|private-adult-source/);
    for (const input of inputs()) {
      input.focus(); input.select();
      const clipboard = new Map();
      input.fire('copy', { clipboardData: { setData: (type, value) => clipboard.set(type, value) } });
      assert.doesNotMatch(clipboard.get('text/plain') || '', /成人词条|adult-positive|adult-negative/, '原生复制不能绕过分级');
    }
    const before = inputs().map(input => input.value);
    await compose.addSourceToPlan(LOCKED_ITEM);
    await compose.addSourceToPlan(LOCKED_ITEM, { negativeOnly: true });
    assert.deepEqual(inputs().map(input => input.value), before, '锁定素材的完整与仅负向入口都必须拒绝');
    await view.flush();

    /* —— 复制历史的三条分支 —— */
    state.allowNsfw = false;
    view.render();
    ref('#relayHistoryToggle').fire('click');   // 展开成品记录面板

    const copyIds = new Set(copiedRecords.map(record => record.id));
    const allCards = () => ref('#relayHistoryList').children;
    const cards = () => allCards().filter(card => !copyIds.has(card.dataset.historyId));
    assert.equal(allCards().length, 7, '三次成功复制与原有四条历史都应显示');
    for (const { id, text } of copiedRecords) {
      const card = allCards().find(item => item.dataset.historyId === id);
      assert.ok(card, '新成品记录能打开');
      assert.ok(visibleText(card).includes(text), '记录预览与已复制文本相同');
      const copy = elementsIn(card, item => item.tagName === 'BUTTON' && item.textContent === '再次复制')[0];
      assert.ok(copy, '完整成品记录提供再次复制');
      const beforeWrites = clipboardWrites.length;
      await fireAsync(copy, 'click');
      assert.deepEqual(clipboardWrites.slice(beforeWrites), [text], '成品记录能再次复制原文');
    }
    assert.equal(JSON.parse(storage.get(v4.TAG_RELAY_STORAGE_KEY)).history.length, 7,
      '再次复制历史不应重复收录成品');
    assert.equal(cards().length, 4);
    const [usable, locked, emptyItems, noAccess] = cards();

    // ① 完整且未锁：显示输出预览，两个动作按钮都在
    assert.match(visibleText(usable), /sunlight/);
    assert.equal(buttonsIn(usable).length, 2, '可用记录必须同时提供「再次复制」和「恢复为方案」');

    // ② items.some(itemLocked)：正文不得露出，动作按钮必须撤掉
    assert.doesNotMatch(visibleText(locked), /adult-positive/, '锁定记录的明文不许出现在卡片上');
    assert.equal(buttonsIn(locked).length, 0);

    // ③ 空 items 却有输出 → 无法核验，按 stale 处理
    assert.doesNotMatch(visibleText(emptyItems), /orphan-output/);
    assert.equal(buttonsIn(emptyItems).length, 0);

    // ④ 条目缺 access 布尔 → snapshotComplete 被打回 false，同样按 stale 处理
    assert.doesNotMatch(visibleText(noAccess), /legacy-output/);
    assert.equal(buttonsIn(noAccess).length, 0);

    /* stale 与 locked 的解释必须是两句不同的话：「开开关就能解锁」只对 locked 成立，
       对 stale 是死路，混为一谈等于骗用户去试一个永远不会成功的操作。 */
    assert.notEqual(visibleText(locked), visibleText(emptyItems));
    assert.notEqual(visibleText(locked), visibleText(noAccess));

    // 开回权限：locked 那条复活，两条 stale 永远不会
    state.allowNsfw = true;
    view.render();
    const [, unlockedCard, stillEmpty, stillNoAccess] = cards();
    assert.match(visibleText(unlockedCard), /adult-positive/, '重新开启权限后锁定记录必须恢复可用');
    assert.equal(buttonsIn(unlockedCard).length, 2);
    assert.equal(buttonsIn(stillEmpty).length, 0, '缺快照是数据缺陷，开关全开也解不开');
    assert.equal(buttonsIn(stillNoAccess).length, 0);

    // 详情选段经过 editor → store 后仍是原来源片段；历史恢复不能重新生成身份或入库时间。
    const fragment = normalizeRelayEntry(snapshotFragment({ id: 'selected-source', title: '选择片段', tags: '1.2::backpack, gloves::',
      _srcCodexId: 'book-safe', rating: 'safe', path: ['outdoors'] },
    { text: '1.2::backpack::', channel: 'positive', scope: 'selection' }));
    await compose.addSourceToPlan(fragment, { focus: false });
    await view.flush();
    const stored = JSON.parse(storage.get(v4.TAG_RELAY_STORAGE_KEY));
    const plan = v4.getActivePlan(stored);
    const fold = v4.planFolds(plan).find(item => item.entryId === 'selected-source');
    assert.ok(fold, '所选片段进入 v4 持久化折叠表');
    assert.equal(fold.body, fragment.prompt);
    for (const field of ['key', 'sourceKey', 'fragmentKey', 'relayKey', 'scope', 'channel', 'addedAt']) {
      assert.equal(fold[field], fragment[field], `来源片段 ${field} 不得在编辑器重建时丢失`);
    }
    const record = v4.recordCopyHistory(stored, { plan });
    const restored = v4.restoreHistoryAsPlan(stored, record.id, { isLocked: snapshotLocked });
    assert.deepEqual(v4.planFolds(restored).find(item => item.entryId === 'selected-source'), fold,
      '成品恢复必须保住完整旁路条目，包括来源身份与原 addedAt');
  });

  /* ============================================================
     9. copyText 的 accessGuard：抛异常必须 fail-closed
     ============================================================ */

  const { copyText } = await import('../site/assets/app/copy.js');

  const spyClipboard = () => {
    const record = { writes: [] };
    record.clipboardOptions = {
      navigatorApi: { clipboard: { writeText: async value => { record.writes.push(value); } } },
      documentApi: { execCommand() { record.writes.push('execCommand'); return true; } },
    };
    return record;
  };

  await withAccess({}, async () => {
    const thrown = spyClipboard();
    const blocked = await copyText('secret', '已复制', null, {
      accessGuard: () => { throw new Error('分级状态读取失败'); },
      clipboardOptions: thrown.clipboardOptions,
      manualFallback: false,
    });
    assert.deepEqual(blocked, { ok: false, blocked: true }, 'accessGuard 抛异常 = 判不出来 = 拒绝');
    assert.deepEqual(thrown.writes, [], '拒绝时一个字节都不许进剪贴板');

    const denied = spyClipboard();
    assert.deepEqual(
      await copyText('secret', '已复制', null, { accessGuard: () => false, clipboardOptions: denied.clipboardOptions, manualFallback: false }),
      { ok: false, blocked: true },
    );
    assert.deepEqual(denied.writes, []);

    const allowed = spyClipboard();
    const ok = await copyText('plain', '已复制', null, {
      accessGuard: () => true,
      clipboardOptions: allowed.clipboardOptions,
      manualFallback: false,
    });
    assert.equal(ok.ok, true, '守卫放行时必须照常复制，否则测的就不是门控而是「全都不许复制」');
    assert.deepEqual(allowed.writes, ['plain']);
  });

  /* ============================================================
     10. scrubClipboardFallback：撤权时真的把 textarea 清空
     ============================================================ */

  const { scrubClipboardFallback } = await import('../site/assets/app/clipboard-fallback.js');

  {
    const savedGetElementById = globalThis.document.getElementById;
    try {
      globalThis.document.getElementById = () => null;
      assert.equal(scrubClipboardFallback(), false, '面板从未打开过时安静返回 false');

      const area = fakeElement('textarea');
      area.value = '已锁定的成人明文';
      const mask = fakeElement('div');
      mask.id = 'clipboardFallback';
      mask.hidden = false;                 // 面板正开着
      mask.classList.add('show');
      mask.querySelector = () => area;
      globalThis.document.getElementById = id => (id === 'clipboardFallback' ? mask : null);

      assert.equal(scrubClipboardFallback({ historyMode: 'none' }), true);
      assert.equal(area.value, '', '撤权后 textarea 里不能再留着原文');
      assert.equal(mask.hidden, true, '清空之后面板本身也要关掉');
    } finally {
      globalThis.document.getElementById = savedGetElementById;
    }
  }
} finally {
  if (savedNavigatorLocks) Object.defineProperty(testNavigator, 'locks', savedNavigatorLocks);
  else delete testNavigator.locks;
  if (savedNavigatorClipboard) Object.defineProperty(testNavigator, 'clipboard', savedNavigatorClipboard);
  else delete testNavigator.clipboard;
  if (installedTestNavigator) delete globalThis.navigator;
  for (const [name, value] of Object.entries(savedGlobals)) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
}

/* ============================================================
   11. 只能静态测的架构约束
   ============================================================ */

{
  const [snapshotSource, coreSource] = await Promise.all([
    readFile(new URL('tag-relay-snapshot.js', APP), 'utf8'),
    readFile(new URL('tag-relay-core.js', APP), 'utf8'),
  ]);

  // 注释里当然可以谈 localStorage（那正是解释「为什么不读盘」的地方），只查真实代码
  const code = source => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

  /* 只能静态测的理由：读盘拿到的**恰好是过期值**这件事没法在单进程里稳定复现——
     ui.js 是在会话内直接改 state.allowNsfw 的，同标签页的写入根本不触发 storage 事件。
     一旦 snapshotLocked 改成读 localStorage，行为测试里的假 storage 反而会跟着一起对，
     真实浏览器里才在用户关掉开关的那一刻放行。所以这条只能盯住「源码里不许出现」。 */
  assert.doesNotMatch(
    code(snapshotSource),
    /localStorage|sessionStorage/,
    'snapshotLocked 判分级只许读内存里的 state，读盘会读到过期值',
  );

  /* 只能静态测的理由：core 在 Node 里本来就能 import 到 state/access（跑得通不代表没违规），
     真正要守的是「core 必须零 DOM、可直测」这条结构约束——它只在依赖图上体现。
     restoreHistoryAsPlan 的 isLocked 谓词由调用方注入，正是这条约束的产物。 */
  assert.doesNotMatch(
    code(coreSource),
    /from\s+'\.\/(state|access|ui|data|media)\.js'/,
    'tag-relay-core.js 必须保持零 DOM、零分级状态依赖，分级判定只能由调用方注入',
  );
}

console.log('tag relay access: all tests passed');
