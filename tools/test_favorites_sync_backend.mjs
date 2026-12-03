import assert from 'node:assert/strict';

import {
  accountRequest, advance, callHandler, freezeClock, makeAccountEnv, now, restoreClock, signInAs as signInFixture,
} from './account-test-harness.mjs';
import { onRequestPost as pushPost } from '../functions/api/sync/push.js';
import { onRequestPost as pullPost } from '../functions/api/sync/pull.js';
import { onRequestGet as listGet } from '../functions/api/sync/snapshots/index.js';
import { onRequestGet as dayGet } from '../functions/api/sync/snapshots/[day].js';
import {
  NOTE_SEPARATOR, SYNC_LIMITS, applyPush, beijingDay, mergeNotes, readChanges, readLiveLibrary, validateOp,
} from '../functions/_sync.js';

freezeClock(Date.UTC(2026, 10, 30, 4, 0, 0));
let opCounter = 0;
const op = (type, fields = {}) => ({ type, opId: `op-${String(opCounter += 1).padStart(6, '0')}`, ...fields });
const item = (key, fields = {}) => op('item.put', { key, addedAt: '2026-11-01T00:00:00.000Z', ...fields });
const accountByCookie = new Map();

async function signInAs(env, email) {
  const account = await signInFixture(env, email);
  accountByCookie.set(account.cookie, account.userId);
  return account;
}

async function syncHandler(handler, env, path, options = {}) {
  const request = accountRequest(path, options);
  const expectedUserId = options.expectedUserId ?? accountByCookie.get(options.cookie);
  if (expectedUserId) request.headers.set('x-expected-user-id', expectedUserId);
  const response = await handler({ env, request, params: options.params || {} });
  return { status: response.status, body: await response.json(), headers: response.headers };
}
async function push(env, cookie, ops, generation = 1) {
  return syncHandler(pushPost, env, '/api/sync/push', { cookie, body: { generation, ops } });
}
async function pull(env, cookie, since = 0, generation = 1) {
  return syncHandler(pullPost, env, '/api/sync/pull', { cookie, body: { since, generation } });
}
const live = (env, userId) => readLiveLibrary(env.USER_DB, userId);
const status = response => response.body.results.map(result => result.status);

// 操作校验。
{
  assert.ok(validateOp(item('a:1')));
  assert.equal(validateOp({ type: 'item.put', opId: 'short', key: 'a:1' }), null, 'opId 太短');
  assert.equal(validateOp(op('item.put', { key: 'no-colon' })), null);
  assert.equal(validateOp(op('item.put', { key: 'a:1\u0000' })), null);
  assert.equal(validateOp(op('note.set', { key: 'a:1', text: 'x' })), null, '缺 baseRev');
  assert.equal(validateOp(op('note.set', { key: 'a:1', text: 'x'.repeat(SYNC_LIMITS.maxNote + 1), baseRev: 0 })), null);
  assert.equal(validateOp(op('folder.put', { id: 'fd_1', name: '   ', order: 0 })), null);
  assert.equal(validateOp(op('folder.put', { id: 'fd_1', name: '一'.repeat(21), order: 0 })), null);
  assert.equal(validateOp(op('folder.put', { id: '_unsorted', name: 'x', order: 0 })), null);
  assert.equal(validateOp(op('member.put', { key: 'a:1', folderId: 'bad id' })), null);
  assert.equal(validateOp(op('drop.table', {})), null);
  assert.equal(validateOp(op('folder.put', { id: 'fd_1', name: ' 画风 ', order: 2 })).name, '画风');
  assert.equal(mergeNotes('', 'b'), 'b');
  assert.equal(mergeNotes('a', ''), 'a');
  assert.equal(mergeNotes('a', 'a'), 'a');
  assert.equal(mergeNotes('a' + NOTE_SEPARATOR + 'b', 'b'), 'a' + NOTE_SEPARATOR + 'b');
  assert.equal(mergeNotes('a', 'b'), 'a' + NOTE_SEPARATOR + 'b');
}

// 前置检查：开关、登录、同源、格式。
{
  const env = makeAccountEnv();
  const { cookie } = await signInAs(env, 'sync-auth@example.com');
  assert.equal((await push(makeAccountEnv({ ACCOUNTS_ENABLED: 'false' }), cookie, [item('a:1')])).status, 503);
  assert.equal((await push(env, '', [item('a:1')])).status, 401);
  assert.equal((await callHandler(pushPost, env, '/api/sync/push', { cookie, origin: 'https://evil.example', body: { generation: 1, ops: [item('a:1')] } })).status, 403);
  const bad = await push(env, cookie, [item('a:1'), { type: 'item.put', opId: 'x' }]);
  assert.equal(bad.body.code, 'BAD_OP');
  assert.equal(bad.body.index, 1);
  assert.equal((await push(env, cookie, [])).status, 400);
  assert.equal((await push(env, cookie, Array.from({ length: SYNC_LIMITS.maxOps + 1 }, (_, i) => item('a:' + i)))).status, 400);
  assert.equal((await push(env, cookie, [item('a:1')], 2)).body.code, 'RESYNC', 'generation 对不上');
  assert.equal((await pull(env, cookie, -1)).status, 400);
  const oldPage = await callHandler(pullPost, env, '/api/sync/pull', { cookie, body: { since: 0, generation: 1 } });
  assert.equal(oldPage.body.code, 'CLIENT_OUTDATED');
  const other = await signInAs(env, 'other-sync-auth@example.com');
  advance(25 * 60 * 60 * 1000);
  const stalePage = await syncHandler(pullPost, env, '/api/sync/pull', {
    cookie: other.cookie, expectedUserId: accountByCookie.get(cookie), body: { since: 0, generation: 1 },
  });
  assert.equal(stalePage.body.code, 'ACCOUNT_CHANGED');
  assert.equal(stalePage.headers.has('set-cookie'), false);
  const before = env.USER_DB.rows('SELECT renewed_at FROM sessions WHERE user_id = ?', other.userId)[0].renewed_at;
  const background = await pull(env, other.cookie, 0);
  assert.equal(background.status, 200);
  assert.equal(background.headers.has('set-cookie'), false);
  assert.equal(env.USER_DB.rows('SELECT renewed_at FROM sessions WHERE user_id = ?', other.userId)[0].renewed_at, before);
}

// 基本上传、拉取与重放。
{
  const env = makeAccountEnv();
  const { cookie, userId } = await signInAs(env, 'basic@example.com');
  const ops = [
    op('folder.put', { id: 'fd_style', name: '画风', order: 0, createdAt: '2026-11-01T00:00:00.000Z' }),
    item('a:1', { note: '第一条' }),
    item('a:2'),
    op('member.put', { key: 'a:1', folderId: 'fd_style', addedAt: '2026-11-02T00:00:00.000Z' }),
    op('presets.set', { version: 1 }),
  ];
  const first = await push(env, cookie, ops);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(status(first), ['applied', 'applied', 'applied', 'applied', 'applied']);
  assert.equal(first.body.seq, 5);
  const changes = await pull(env, cookie, 0);
  assert.equal(changes.body.cursor, 5);
  assert.equal(changes.body.more, false);
  assert.equal(changes.body.presetsSeeded, 1);
  assert.deepEqual(changes.body.items.map(row => [row.key, row.note, row.deleted]), [['a:1', '第一条', false], ['a:2', '', false]]);
  assert.deepEqual(changes.body.folders.map(row => [row.id, row.name]), [['fd_style', '画风']]);
  assert.deepEqual(changes.body.memberships.map(row => [row.key, row.folderId, row.deleted]), [['a:1', 'fd_style', false]]);
  assert.equal((await pull(env, cookie, 5)).body.items.length, 0, '游标之后没有变化');

  // 网络重试把同一批操作再发一次：只返回原结果。
  const replay = await push(env, cookie, ops);
  assert.ok(replay.body.results.every(result => result.duplicate));
  assert.equal(replay.body.seq, 5);
  assert.equal(env.USER_DB.rows('SELECT seq FROM sync_state WHERE user_id = ?', userId)[0].seq, 5);

  // 已收藏的条目再收藏一次不产生变化；更早的收藏时间会被记下。
  const again = await push(env, cookie, [item('a:2', { addedAt: '2026-10-01T00:00:00.000Z' }), item('a:1')]);
  assert.deepEqual(status(again), ['applied', 'applied']);
  const rows = (await pull(env, cookie, 5)).body.items;
  assert.deepEqual(rows.map(row => [row.key, row.addedAt]), [['a:2', '2026-10-01T00:00:00.000Z']]);
}

// 备注：版本对得上直接改；对不上两段都留；相同内容不算变化。
{
  const env = makeAccountEnv();
  const { cookie, userId } = await signInAs(env, 'notes@example.com');
  await push(env, cookie, [item('n:1')]);
  const rev = (await pull(env, cookie, 0)).body.items[0].noteRev;
  assert.deepEqual(status(await push(env, cookie, [op('note.set', { key: 'n:1', text: '电脑上写的', baseRev: rev })])), ['applied']);
  const phone = await push(env, cookie, [op('note.set', { key: 'n:1', text: '手机上写的', baseRev: rev })]);
  assert.deepEqual(status(phone), ['merged']);
  assert.equal((await live(env, userId)).items[0].note, '电脑上写的' + NOTE_SEPARATOR + '手机上写的');
  const seqBefore = env.USER_DB.rows('SELECT seq FROM fav_items WHERE user_id = ?', userId)[0].seq;
  await push(env, cookie, [op('note.set', { key: 'n:1', text: '手机上写的', baseRev: rev })]);
  assert.equal(env.USER_DB.rows('SELECT seq FROM fav_items WHERE user_id = ?', userId)[0].seq, seqBefore, '重复的一段不再追加');
  assert.deepEqual(status(await push(env, cookie, [op('note.set', { key: 'missing:1', text: 'x', baseRev: 0 })])), ['ignored']);
}

// 收藏夹：重名加后缀并守住 20 字；删掉的夹不能被同 ID 复活；上限 100。
{
  const env = makeAccountEnv();
  const { cookie, userId } = await signInAs(env, 'folders@example.com');
  const long = '一二三四五六七八九十一二三四五六七八九十';
  const result = await push(env, cookie, [
    op('folder.put', { id: 'fd_a', name: '画风', order: 0 }),
    op('folder.put', { id: 'fd_b', name: '画风', order: 1 }),
    op('folder.put', { id: 'fd_c', name: '画风', order: 2 }),
    op('folder.put', { id: 'fd_d', name: long, order: 3 }),
    op('folder.put', { id: 'fd_e', name: long, order: 4 }),
  ]);
  assert.deepEqual(result.body.results.map(r => r.name || r.status), ['applied', '画风 2', '画风 3', 'applied', long.slice(0, 18) + ' 2']);
  // 重命名自己不算撞名。
  assert.deepEqual(status(await push(env, cookie, [op('folder.put', { id: 'fd_b', name: '画风 2', order: 1 })])), ['applied']);
  await push(env, cookie, [op('folder.del', { id: 'fd_preset_character' }), op('folder.put', { id: 'fd_preset_character', name: '角色', order: 5 })]);
  await push(env, cookie, [op('folder.del', { id: 'fd_preset_character' })]);
  const revived = await push(env, cookie, [op('folder.put', { id: 'fd_preset_character', name: '角色', order: 5 })]);
  assert.deepEqual(revived.body.results.map(r => r.reason), ['deleted'], '删掉的预制夹不会被别的设备补回');
  const many = Array.from({ length: 100 }, (_, i) => op('folder.put', { id: 'fd_n' + i, name: '夹' + i, order: 10 + i }));
  const filled = [...status(await push(env, cookie, many.slice(0, 50))), ...status(await push(env, cookie, many.slice(50)))];
  assert.equal(filled.filter(s => s === 'limit').length, 5, '已有 5 个，第 96 个起超限');
  assert.equal((await live(env, userId)).folders.length, 100);
}

// 删除优先：删收藏 / 删收藏夹后归属失效；重新收藏不会让旧归属复活；归入已删除的对象作废。
{
  const env = makeAccountEnv();
  const { cookie, userId } = await signInAs(env, 'cascade@example.com');
  await push(env, cookie, [
    op('folder.put', { id: 'fd_1', name: '一', order: 0 }), op('folder.put', { id: 'fd_2', name: '二', order: 1 }),
    item('c:1', { note: '备注' }), item('c:2'),
    op('member.put', { key: 'c:1', folderId: 'fd_1' }), op('member.put', { key: 'c:1', folderId: 'fd_2' }),
    op('member.put', { key: 'c:2', folderId: 'fd_2' }),
  ]);
  assert.equal((await live(env, userId)).memberships.length, 3);
  await push(env, cookie, [op('item.del', { key: 'c:1' })]);
  let state = await live(env, userId);
  assert.deepEqual(state.memberships.map(m => m.itemKey), ['c:2']);
  assert.equal(env.USER_DB.rows("SELECT note FROM fav_items WHERE item_key = 'c:1'")[0].note, '', '删除收藏时备注一起清掉');
  await push(env, cookie, [item('c:1')]);
  state = await live(env, userId);
  assert.deepEqual(state.memberships.map(m => m.itemKey), ['c:2'], '重新收藏不带回旧归属');
  assert.equal(state.items.find(i => i.key === 'c:1').note, '');
  await push(env, cookie, [op('member.put', { key: 'c:1', folderId: 'fd_1' })]);
  assert.equal((await live(env, userId)).memberships.length, 2);

  await push(env, cookie, [op('folder.del', { id: 'fd_2' })]);
  state = await live(env, userId);
  assert.deepEqual(state.memberships.map(m => [m.itemKey, m.folderId]), [['c:1', 'fd_1']]);
  assert.equal(state.items.length, 2, '删收藏夹不删收藏');
  const voided = await push(env, cookie, [
    op('member.put', { key: 'c:2', folderId: 'fd_2' }), op('member.put', { key: 'gone:1', folderId: 'fd_1' }),
    op('member.del', { key: 'c:2', folderId: 'fd_2' }), op('item.del', { key: 'gone:1' }),
  ]);
  assert.deepEqual(status(voided), ['ignored', 'ignored', 'ignored', 'ignored']);
  // 同一批里先归类再删收藏：归属随之失效。
  await push(env, cookie, [item('c:3'), op('member.put', { key: 'c:3', folderId: 'fd_1' }), op('item.del', { key: 'c:3' })]);
  assert.deepEqual((await live(env, userId)).memberships.map(m => m.itemKey), ['c:1']);
  // 拉取能看到删除标记和 cleared_seq，设备据此自己联动删除。
  const deletion = (await pull(env, cookie, 0)).body.items.find(row => row.key === 'c:3');
  assert.equal(deletion.deleted, true);
  assert.equal(deletion.clearedSeq, deletion.seq);
}

// 收藏总数上限 30000。
{
  const env = makeAccountEnv();
  const { cookie, userId } = await signInAs(env, 'many@example.com');
  env.USER_DB.rows(`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO fav_items (user_id, item_key, seq, updated_at) SELECT ?, 'bulk:' || i, i, 0 FROM n
  `, SYNC_LIMITS.maxItems - 1, userId);
  env.USER_DB.rows('INSERT INTO sync_state (user_id, seq, updated_at) VALUES (?, ?, 0)', userId, SYNC_LIMITS.maxItems - 1);
  assert.deepEqual(status(await push(env, cookie, [item('x:1'), item('x:2'), item('bulk:5')])), ['applied', 'limit', 'applied']);
  await push(env, cookie, [op('item.del', { key: 'bulk:1' })]);
  assert.deepEqual(status(await push(env, cookie, [item('x:2')])), ['applied'], '删掉一条后又能收藏');
}

// 拉取分页：每页按 seq 截断，翻完不重不漏。
{
  const env = makeAccountEnv();
  const { cookie, userId } = await signInAs(env, 'pages@example.com');
  const ops = [];
  for (let i = 0; i < 7; i += 1) ops.push(item('p:' + i));
  for (let i = 0; i < 4; i += 1) ops.push(op('folder.put', { id: 'fd_' + i, name: 'f' + i, order: i }));
  for (let i = 0; i < 6; i += 1) ops.push(op('member.put', { key: 'p:' + i, folderId: 'fd_' + (i % 4) }));
  await push(env, cookie, ops);
  const seen = [];
  let since = 0;
  let pages = 0;
  for (;;) {
    const page = await readChanges(env, userId, { since, generation: 1, limit: 3 });
    const all = [...page.items, ...page.folders, ...page.memberships];
    assert.ok(all.length <= 3);
    assert.ok(all.every(row => row.seq > since && row.seq <= page.cursor));
    seen.push(...all.map(row => row.seq));
    pages += 1;
    if (!page.more) { assert.equal(page.cursor, 17); break; }
    assert.ok(page.cursor > since);
    since = page.cursor;
  }
  assert.ok(pages >= 6);
  assert.deepEqual(seen.sort((a, b) => a - b), Array.from({ length: 17 }, (_, i) => i + 1));
}

// 乐观锁：读出之后有另一次上传抢先，本次一行都不写，返回 RETRY。
{
  const env = makeAccountEnv();
  const { cookie, userId } = await signInAs(env, 'race@example.com');
  await push(env, cookie, [item('r:1')]);
  const db = env.USER_DB;
  const originalBatch = db.batch.bind(db);
  let interfered = false;
  db.batch = async statements => {
    if (!interfered && statements.length > 2 && /UPDATE sync_state SET seq/.test(statements[0].sql)) {
      interfered = true;
      db.rows("UPDATE sync_state SET seq = seq + 1, last_push_id = 'other' WHERE user_id = ?", userId);
    }
    return originalBatch(statements);
  };
  const raced = await push(env, cookie, [item('r:2'), op('folder.put', { id: 'fd_r', name: 'r', order: 0 })]);
  assert.equal(raced.status, 409);
  assert.equal(raced.body.code, 'RETRY');
  assert.equal(db.rows("SELECT COUNT(*) AS n FROM fav_items WHERE item_key = 'r:2'")[0].n, 0);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM fav_folders')[0].n, 0);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM sync_receipts')[0].n, 1, '只有第一次上传的回执');
  assert.deepEqual(status(await push(env, cookie, [item('r:2')])), ['applied'], '重试成功');
}

// 整份重拉：游标超前、落后于清理、generation 换代；since 为 0 总能拉。
{
  const env = makeAccountEnv();
  const { cookie, userId } = await signInAs(env, 'resync@example.com');
  await push(env, cookie, [item('s:1'), item('s:2')]);
  assert.equal((await pull(env, cookie, 99)).body.code, 'RESYNC');
  env.USER_DB.rows('UPDATE sync_state SET generation = 2 WHERE user_id = ?', userId);
  const stale = await pull(env, cookie, 1, 1);
  assert.equal(stale.body.code, 'RESYNC');
  assert.equal(stale.body.generation, 2);
  assert.equal((await pull(env, cookie, 0, 1)).body.generation, 2, '整份拉取不看旧 generation');
  assert.equal((await push(env, cookie, [item('s:3')], 1)).body.code, 'RESYNC');
  assert.deepEqual(status(await push(env, cookie, [item('s:3')], 2)), ['applied']);
}

// 云端历史：每天第一次上传前留一份改动前的云端状态；只列最近 7 天；按天取回。
// 同一天的维护顺带清理 180 天前的删除标记，落后于清理点的设备要整份重拉。
{
  const env = makeAccountEnv();
  let { cookie, userId } = await signInAs(env, 'history@example.com');
  const day1 = beijingDay(now());
  await push(env, cookie, [item('h:1', { note: '旧备注' }), op('folder.put', { id: 'fd_h', name: '历史', order: 0 }),
    op('member.put', { key: 'h:1', folderId: 'fd_h' }), op('presets.set', { version: 1 })]);
  assert.equal(env.USER_SNAPSHOTS.objects.size, 0, '云端是空的时不留历史');
  await push(env, cookie, [item('h:2')]);
  assert.equal(env.USER_SNAPSHOTS.objects.size, 0, '同一天只在第一次上传前留');

  advance(24 * 60 * 60 * 1000);
  const day2 = beijingDay(now());
  await push(env, cookie, [op('item.del', { key: 'h:1' })]);
  assert.ok(env.USER_SNAPSHOTS.objects.has(`users/${userId}/${day2}.json.gz`));
  const list = await syncHandler(listGet, env, '/api/sync/snapshots', { method: 'GET', cookie });
  assert.equal(list.body.snapshots.length, 1);
  const [listed] = list.body.snapshots;
  assert.deepEqual([listed.day, listed.items, listed.folders], [day2, 2, 1]);
  assert.ok(listed.bytes > 0 && listed.createdAt === now(), '带大小和留存时刻');
  const doc = await syncHandler(dayGet, env, `/api/sync/snapshots/${day2}`, { method: 'GET', cookie, params: { day: day2 } });
  assert.equal(doc.status, 200);
  assert.equal(doc.body.library.format, 'novelai-tag-favorites-library');
  assert.equal(doc.body.library.presetsSeeded, 1);
  assert.deepEqual(doc.body.library.items.map(i => [i.key, i.note]), [['h:1', '旧备注'], ['h:2', '']], '是删除前的状态');
  assert.deepEqual(doc.body.library.memberships, [{ itemKey: 'h:1', folderId: 'fd_h', addedAt: null }]);
  assert.equal((await syncHandler(dayGet, env, `/api/sync/snapshots/${day1}`, { method: 'GET', cookie, params: { day: day1 } })).status, 404);
  assert.equal((await syncHandler(dayGet, env, '/api/sync/snapshots/x', { method: 'GET', cookie, params: { day: '../x' } })).status, 404);

  // 别的账号读不到。
  const other = await signInAs(env, 'history-other@example.com');
  assert.deepEqual((await syncHandler(listGet, env, '/api/sync/snapshots', { method: 'GET', cookie: other.cookie })).body.snapshots, []);
  assert.equal((await syncHandler(dayGet, env, `/api/sync/snapshots/${day2}`, { method: 'GET', cookie: other.cookie, params: { day: day2 } })).status, 404);

  // 8 天后不再列出（R2 生命周期规则会删掉对象）。
  advance(8 * 24 * 60 * 60 * 1000);
  assert.ok(!(await syncHandler(listGet, env, '/api/sync/snapshots', { method: 'GET', cookie })).body.snapshots.some(s => s.day === day2));

  // 180 天后：删除标记被清理，旧游标必须整份重拉。
  const oldCursor = (await pull(env, cookie, 0)).body.cursor;
  advance(181 * 24 * 60 * 60 * 1000);
  assert.equal((await push(env, cookie, [item('h:3')])).status, 401, '半年没用，登录已过期');
  ({ cookie } = await signInAs(env, 'history@example.com'));
  assert.equal((await push(env, cookie, [item('h:3')])).status, 200);
  assert.equal(env.USER_DB.rows("SELECT COUNT(*) AS n FROM fav_items WHERE item_key = 'h:1'")[0].n, 0, '删除标记已清理');
  assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM fav_memberships')[0].n, 0, '失效归属已清理');
  assert.ok(env.USER_DB.rows('SELECT purged_before_seq FROM sync_state WHERE user_id = ?', userId)[0].purged_before_seq > 0);
  assert.equal((await pull(env, cookie, oldCursor - 2)).body.code, 'RESYNC');
  assert.equal((await pull(env, cookie, 0)).status, 200);
}

// 同日另一上传抢先完成后，迟来的旧上传不能用新状态覆盖当天的历史。
{
  const env = makeAccountEnv();
  const { cookie } = await signInAs(env, 'history-race@example.com');
  await push(env, cookie, [item('r:1'), item('r:2')]);
  advance(24 * 60 * 60 * 1000);
  const day = beijingDay(now());
  const db = env.USER_DB;
  const originalBatch = db.batch.bind(db);
  const reading = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let paused = false;
  db.batch = async statements => {
    if (!paused && statements[0]?.sql.includes('SELECT item_key, added_at, note FROM fav_items')) {
      paused = true;
      reading.resolve();
      await resume.promise;
    }
    return originalBatch(statements);
  };
  const stale = push(env, cookie, [item('r:3')]);
  await reading.promise;
  try {
    assert.equal((await push(env, cookie, [op('item.del', { key: 'r:1' })])).status, 200);
  } finally {
    resume.resolve();
  }
  assert.equal((await stale).body.code, 'RETRY');
  const snapshot = await syncHandler(dayGet, env, '/api/sync/snapshots/' + day, { method: 'GET', cookie, params: { day } });
  assert.deepEqual(snapshot.body.library.items.map(row => row.key), ['r:1', 'r:2']);
}

// 账号之间完全隔离：同样的 key / 夹 ID 各算各的。
{
  const env = makeAccountEnv();
  const a = await signInAs(env, 'iso-a@example.com');
  const b = await signInAs(env, 'iso-b@example.com');
  await push(env, a.cookie, [item('i:1'), op('folder.put', { id: 'fd_shared', name: 'A 的夹', order: 0 })]);
  assert.deepEqual((await pull(env, b.cookie, 0)).body.items, []);
  assert.deepEqual(status(await push(env, b.cookie, [item('i:1'), op('member.put', { key: 'i:1', folderId: 'fd_shared' })])), ['applied', 'ignored']);
  assert.deepEqual(status(await push(env, b.cookie, [op('folder.put', { id: 'fd_shared', name: 'A 的夹', order: 0 })])), ['applied'], '不和别的账号撞名');
  const aState = await live(env, a.userId);
  assert.equal(aState.folders[0].name, 'A 的夹');
  assert.equal(aState.memberships.length, 0);
  assert.equal((await applyPush(env, b.userId, { generation: 1, ops: [validateOp(op('item.del', { key: 'i:1' }))] })).results[0].status, 'applied');
  assert.equal((await live(env, a.userId)).items.length, 1);
}

// 省读取：在用条数记在 sync_state，上传不再 COUNT；没记过（NULL）时数一次补上；拉取不写限流行；清理走部分索引。
{
  const env = makeAccountEnv();
  const { cookie, userId } = await signInAs(env, 'costs@example.com');
  const db = env.USER_DB;
  const seen = [];
  const prepare = db.prepare.bind(db);
  db.prepare = sql => { seen.push(sql); return prepare(sql); };
  const counted = () => seen.filter(sql => /COUNT\(\*\) AS n FROM fav_items/.test(sql)).length;
  const live = () => db.rows('SELECT live_items FROM sync_state WHERE user_id = ?', userId)[0].live_items;

  await push(env, cookie, [item('k:1'), item('k:2'), item('k:3')]);
  assert.equal(counted(), 1, '第一次上传（还没记过）数一次');
  assert.equal(live(), 3);
  await push(env, cookie, [item('k:4'), op('item.del', { key: 'k:1' }), item('k:2')]);
  assert.equal(counted(), 1, '记过以后不再数');
  assert.equal(live(), 3);
  db.rows('UPDATE sync_state SET live_items = NULL WHERE user_id = ?', userId);
  await push(env, cookie, [item('k:5')]);
  assert.equal(counted(), 2, 'NULL 时重新数一次');
  assert.equal(live(), 4);

  const bucketsBefore = db.rows('SELECT COALESCE(SUM(request_count), 0) AS n FROM account_rate_buckets')[0].n;
  for (let i = 0; i < 3; i += 1) assert.equal((await pull(env, cookie, 0)).status, 200);
  assert.equal(db.rows('SELECT COALESCE(SUM(request_count), 0) AS n FROM account_rate_buckets')[0].n, bucketsBefore, '拉取不写限流行');
  await push(env, cookie, [item('k:6')]);
  assert.ok(db.rows('SELECT COALESCE(SUM(request_count), 0) AS n FROM account_rate_buckets')[0].n > bucketsBefore, '上传照常限流');

  const plan = sql => JSON.stringify(db.rows('EXPLAIN QUERY PLAN ' + sql, userId, 0));
  for (const [table, index] of [['fav_items', 'fav_items_tomb_idx'], ['fav_folders', 'fav_folders_tomb_idx'], ['fav_memberships', 'fav_memberships_tomb_idx']]) {
    assert.match(plan(`SELECT MAX(seq) FROM ${table} WHERE user_id = ? AND deleted = 1 AND updated_at < ?`), new RegExp(index), table + ' 清理走部分索引');
  }
}

restoreClock();
console.log('PASS favorites sync backend: op validation, idempotent replay, note merge, folder rename, delete-wins cascade, item limit, paging, optimistic lock, resync, daily cloud history, tombstone purge, account isolation, read-cost guards');
