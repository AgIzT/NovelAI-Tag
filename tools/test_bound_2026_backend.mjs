// 2026 合订本接口：真实登录、真实迁移 SQL，账号之间互不可见。
import assert from 'node:assert/strict';
import { callHandler, freezeClock, makeAccountEnv, restoreClock, signInAs } from './account-test-harness.mjs';
import { onRequestGet } from '../functions/api/account/bound-2026.js';

freezeClock(Date.UTC(2026, 11, 31, 4));
const env = makeAccountEnv();
const read = cookie => callHandler(onRequestGet, env, '/api/account/bound-2026', { method: 'GET', cookie });
const page = env.USER_DB.prepare('INSERT INTO bound_2026_pages (user_id, page) VALUES (?, ?)');
const work = env.USER_DB.prepare('INSERT INTO bound_2026_works (submission_id, no) VALUES (?, ?)');
const owner = env.USER_DB.prepare("INSERT INTO submission_owners (submission_id, user_id, linked_at, via, catalog) VALUES (?, ?, 1, 'claim', 'production')");

const reader = await signInAs(env, 'reader@example.com');
const author = await signInAs(env, 'author@example.com');

assert.equal((await read()).status, 401, '没登录不返回任何卡');
assert.equal((await read('fadian_session=forged')).status, 401);
assert.deepEqual((await read(reader.cookie)).body, { ok: true, userId: reader.userId, card: null }, '名单里没有就是 null');

await page.bind(reader.userId, 12).run();
await page.bind(author.userId, 7).run();
for (const [id, no] of [['w-c', 30], ['w-a', 4], ['w-free', 9]]) await work.bind(id, no).run();
for (const id of ['w-c', 'w-a', 'w-2027']) await owner.bind(id, author.userId).run();
const mine = await read(reader.cookie);
assert.deepEqual(mine.body, { ok: true, userId: reader.userId, card: { page: 12, works: [] } });
assert.match(mine.headers.get('cache-control') || '', /no-store/, '个人数据不进缓存');
assert.deepEqual((await read(author.cookie)).body.card, { page: 7, works: [4, 30] }, '各看各的；没有编号的稿不算');
await assert.rejects(async () => page.bind('someone-else', 7).run(), /UNIQUE/i, '页码不能重复');
await assert.rejects(async () => work.bind('w-x', 9).run(), /UNIQUE/i, '投稿编号不能重复');

// 没有页码的账号（2027 年才注册）认领了 2026 年的稿，只有作者卡。
const late = await signInAs(env, 'late@example.com');
await owner.bind('w-free', late.userId).run();
assert.deepEqual((await read(late.cookie)).body.card, { page: null, works: [9] });

// 注销后这一行由触发器带走，别人的页码不变。
await env.USER_DB.prepare('DELETE FROM users WHERE id = ?').bind(author.userId).run();
assert.deepEqual(env.USER_DB.rows('SELECT user_id, page FROM bound_2026_pages').map(row => ({ ...row })), [{ user_id: reader.userId, page: 12 }]);

// 程序先上线、账号库还没建表：当作没有卡，不影响登录。
env.USER_DB.sqlite.exec('DROP TRIGGER bound_2026_after_user_delete; DROP TABLE bound_2026_pages; DROP TABLE bound_2026_works');
assert.deepEqual((await read(reader.cookie)).body, { ok: true, userId: reader.userId, card: null });
assert.equal((await callHandler(onRequestGet, { ...env, ACCOUNTS_ENABLED: 'false' }, '/api/account/bound-2026', { method: 'GET', cookie: reader.cookie })).status, 503);

restoreClock();
console.log('PASS bound 2026 backend: own card only, no card, signed out, account deletion, missing table');
