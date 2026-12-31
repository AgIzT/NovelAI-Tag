// 绘集翻译的站点侧和显示侧。合成词和内存库，不联网。
import assert from 'node:assert/strict';
import { aiEnv, directory } from './ai-test-env.mjs';
import { onRequestGet as shardGet } from '../functions/api/community-zh.js';
import { ZH_SHARD_KEY } from '../functions/_zh-words.js';

const { env, db, admin, runner, sync } = await aiEnv();
const service = (action, body) => runner('translate', action, body);
const status = () => admin('translations');
const save = async patch => {
  const { settings } = await status();
  return admin('translations/settings', { revision:settings.revision, enabled:settings.enabled, show:settings.show,
    nsfw:settings.nsfw, price:settings.price, dailyCap:settings.dailyCap, ...patch });
};
const run = (extra = {}) => ({ id:crypto.randomUUID(), modelId:'translate-base', model:'gemini-demo', items:30, chars:900, rates:null, ...extra });
const done = (id, extra = {}) => service('finish', { id, state:'ok', input:760, output:2400, words:[], ...extra });

/* ---- 开关与花费 ---- */
assert.equal((await sync('review')).status, 200);
assert.equal((await sync('translate')).status, 200);
let now = await status();
assert.equal(now.settings.enabled, false, '迁移后默认关闭');
assert.equal(now.model.code, 'gemini-demo');
assert.equal((await service('begin', run())).reason, 'off');
assert.equal((await save({ enabled:true })).status, 400, '没填价格不能开启');
assert.equal((await save({ enabled:true, price:3500, dailyCap:10000 })).status, 200);
assert.equal((await admin('translations/settings', { revision:1, enabled:true, show:true, nsfw:false, price:1, dailyCap:1 })).status, 409);
assert.equal((await service('begin', run({ model:'other-model' }))).reason, 'no_price', '换了型号，旧价格不能沿用');

const first = run();
assert.equal((await service('begin', first)).granted, true);
assert.equal((await service('begin', run())).reason, 'wait', '同一时间只有一个请求');
const words = [['blue hat','蓝色帽子','a'], ['nonsense','','empty'], ['stopped','','blocked']];
assert.equal((await done(first.id, { words })).status, 200);
assert.equal((await done(first.id, { words:[['blue hat','重复回执','a']] })).status, 200, '回执重投不报错');
assert.equal((await done(crypto.randomUUID(), { words })).status, 409);
now = await status();
assert.deepEqual([now.today.calls, now.today.spend, now.today.words], [1, 3500, 1]);
assert.equal(db.rows("SELECT zh FROM zh_words WHERE key='blue hat'")[0].zh, '蓝色帽子');

const second = run();
assert.equal((await service('begin', second)).granted, true);
await done(second.id);
assert.equal((await service('begin', run())).reason, 'wait', '第三次会超过每日上限');
await save({ dailyCap:1000000 });

// 按 token 计费的模型先按上限占住，拿到用量后按实际结算
const metered = run({ rates:[1.5, 7.5] });
assert.equal((await service('begin', metered)).granted, true);
assert.equal(db.rows(`SELECT charge FROM zh_runs WHERE id='${metered.id}'`)[0].charge, Math.ceil(900 * 1.5 + 8192 * 7.5));
await done(metered.id, { input:800, output:2000 });
assert.equal(db.rows(`SELECT charge FROM zh_runs WHERE id='${metered.id}'`)[0].charge, 800 * 1.5 + 2000 * 7.5);

/* ---- 自动停下 ---- */
const inflated = run();
await service('begin', inflated);
assert.match((await done(inflated.id, { input:27075 })).halted, /单次输入异常/);
assert.equal((await service('begin', run())).reason, 'halted');
assert.equal((await service('words', { after:0, key:'' })).enabled, false);
assert.match((await status()).halted, /27075/);
assert.equal((await admin('translations/resume', {})).status, 200);
assert.equal((await admin('translations/resume', {})).status, 409);
db.rows('UPDATE zh_word_settings SET resumed_at=0');
db.rows('DELETE FROM zh_runs');
for (const [state, expected] of [['format', ''], ['refused', ''], ['network', ''], ['timeout', ''], ['server', /连续 3 次/]]) {
  const one = run();
  assert.equal((await service('begin', one)).granted, true, state);
  const reply = await done(one.id, { state, input:null, output:null });
  if (expected) assert.match(reply.halted, expected); else assert.equal(reply.halted, '', state);
  db.rows(`UPDATE zh_runs SET created_at=created_at-1000`);
}
await admin('translations/resume', {});

// 刚投的稿还没审时让路
db.rows(`INSERT INTO submissions(id,revision,op_id,status,created_at,updated_at,record) VALUES('fresh',1,'o','pending',${Date.now()},${Date.now()},'{}')`);
assert.equal((await service('begin', run())).reason, 'review');
assert.equal((await status()).waiting, true);
db.rows("DELETE FROM submissions WHERE id='fresh'");

/* ---- 译名与分片 ---- */
const read = (headers = {}) => shardGet({ env, request:new Request('https://example.test/api/community-zh', { headers }) });
assert.deepEqual(await (await read()).json(), { schema:1, m:{}, d:{}, a:{} }, '还没有分片时给空表');
const stats = { works:2, translated:3, pending:1, skipped:1, coverage:750 };
const shard = { schema:1, m:{}, d:{ night:'夜晚' }, a:{ 'blue hat':'蓝色帽子' } };
assert.equal((await service('publish', { stats, shard:{ ...shard, a:{ bad:'' } } })).status, 400);
assert.equal((await service('publish', { stats, shard })).published, true);
assert.equal((await service('publish', { stats })).published, false, '只更新统计时保留分片');
const reply = await read();
assert.deepEqual(await reply.json(), shard);
const cached = await read({ 'if-none-match':'W/' + reply.headers.get('etag') });
assert.equal(cached.status, 304);
await save({ show:false });
assert.deepEqual((await (await read()).json()).a, {}, '关闭展示后不再下发译名');
await save({ show:true });

const find = async q => (await admin('translations/words?q=' + encodeURIComponent(q))).items;
assert.deepEqual(await find('Blue_Hat'), [{ key:'blue hat', zh:'蓝色帽子', via:'a' }]);
assert.equal((await find('夜晚'))[0].key, 'night');
assert.equal((await admin('translations/word', { key:'Blue Hat', zh:'x' })).status, 400);
assert.equal((await admin('translations/word', { key:'blue hat', zh:'蓝帽' })).status, 200);
assert.deepEqual(await find('蓝帽'), [{ key:'blue hat', zh:'蓝帽', via:'m', edited:true }], '改完立刻查得到');
const again = run();
await service('begin', again);
await done(again.id, { words:[['blue hat','机器新译','a']] });
const listed = (await service('words', { after:0, key:'' })).words.find(w => w.key === 'blue hat');
assert.deepEqual([listed.zh, listed.manual], ['机器新译', '蓝帽'], '机翻不覆盖人工');
await admin('translations/word', { key:'blue hat', zh:'' });
assert.equal((await find('blue hat'))[0].via, 'a');
db.rows("INSERT INTO zh_words(key,updated_at) SELECT 'k'||value,5 FROM json_each('[" + Array.from({ length:2100 }, (_, i) => i).join() + "]')");
const page = await service('words', { after:0, key:'' });
assert.deepEqual([page.words.length, page.more], [2000, true]);
const last = page.words.at(-1);
const rest = await service('words', { after:last.at, key:last.key });
assert.equal(new Set([...page.words, ...rest.words].map(w => w.key)).size, 2103);
assert.equal((await runner('review', 'words', {})).status, 404);
assert.equal((await runner('translate', 'words', {}, 'wrong')).status, 401);
db.rows("UPDATE store_settings SET value='freeze'");
assert.equal((await admin('translations/word', { key:'blue hat', zh:'冻结' })).status, 409);

/* ---- 灯箱与中文搜索共用这一份 ---- */
let calls = 0, broken = false;
globalThis.localStorage = { getItem:() => null, setItem() {} };
globalThis.fetch = async url => {
  const path = String(url);
  if (path.includes('/api/community-zh')) {
    calls++;
    return broken ? new Response('', { status:503 }) : Response.json({ ...shard, m:{ '1girl':'绘集改名' } });
  }
  if (path.includes('tag_zh/core.json')) return Response.json({ schema:1, m:{}, d:{ '1girl':'单人女性' }, a:{}, shards:[] });
  return new Response('', { status:404 });
};
const zh = await import('../site/assets/app/tag-zh.js');
const { lookupTagZh } = await import('../site/assets/app/tag-zh-core.js');
const { loadCommunityZh } = await import('../site/assets/app/community-tag-zh.js');
broken = true;
await assert.rejects(loadCommunityZh());
assert.equal(calls, 1);
broken = false;
await zh.loadTagZh('community');
assert.equal(zh.isTagZhComplete('community'), true);
const tables = zh.peekTagZh('community');
assert.equal(lookupTagZh(tables, 'blue hat').zh, '蓝色帽子');
assert.equal(lookupTagZh(tables, '1girl').zh, '绘集改名', '绘集里改过的名字优先于主站词库');
assert.equal(lookupTagZh(zh.peekTagZh('other'), '1girl').zh, '单人女性', '不影响其他书');
await zh.loadTagZh('community');
assert.equal(calls, 2, '十分钟内不重复下载');
const { state } = await import('../site/assets/app/state.js');
const { prepareSearchZh } = await import('../site/assets/app/search-zh.js');
state.codex = { id:'community' };
const query = { positiveTerms:['蓝色帽子'], hasErrors:false };
await prepareSearchZh(query)?.pending;
assert.deepEqual(prepareSearchZh(query).translated.get('蓝色帽子'), ['blue hat']);
assert.equal(calls, 2);
assert.ok(ZH_SHARD_KEY.startsWith('community/'));
console.log('Community tag zh: word table, spend guards, shard endpoint, lightbox and search loading: PASS');
process.exit(0);
