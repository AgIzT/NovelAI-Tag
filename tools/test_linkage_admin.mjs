// 真实后台模块与 Pages Functions 直连。仅内存 R2/SQLite、合成稿；任何未登记的 fetch 都失败。
import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import { register } from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import { makeAccountEnv, signInAs, freezeClock, advance, restoreClock } from './account-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { readRecord, writeRecord } from '../functions/_store.js';
import { rebuildCommunity } from '../functions/_lib.js';
import { attachPublicAuthors, linkSubmissions } from '../functions/_account-submissions.js';
import { artworkDraft } from '../functions/_community-artwork.js';
import { communityImagePrompts } from '../site/assets/app/community-codex.js';
import * as v2 from '../functions/api/admin/v2/[[path]].js';
import * as legacy from '../functions/api/admin/community/[[path]].js';
import * as feedback from '../functions/api/admin/feedback.js';
import * as saveFeedback from '../functions/api/admin/feedback-decide.js';
import * as metadata from '../site/assets/community/png-metadata.js';
import * as nativeApi from '../site/assets/admin/api.js';
import * as nativeEditor from '../site/assets/admin/editor.js';
import { createHash } from 'node:crypto';

// 与打包器使用相同的站内模块。Vue 从仓库已有运行时导入，不安装 npm 依赖。
const assets = new URL('../site/assets/', import.meta.url);
register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(id, context, next) {
    const path = id === 'vue' ? 'community/generated/vue-runtime.js' : id.startsWith('@site/') && id.slice(6);
    return path ? { url: new URL(path, ${JSON.stringify(assets)}).href, shortCircuit: true } : next(id, context);
  }
`));
globalThis.window = new EventTarget();
const storage = new Map();
globalThis.sessionStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key) };
const ui = name => import('../admin-ui/src/' + name + '.js');
const { S, D, resetState, putItems, sub } = await ui('state');
const { retry, resetQueue, pendingSaves } = await ui('queue');
const { setToken, v2: get, v2Post: post } = await ui('api');
const drawer = await ui('pages/drawer');
const parts = await ui('pages/parts');
const styles = await ui('pages/style-reviews');
const plaza = await ui('pages/plaza');
const inbox = await ui('pages/feedback');
const { notice, toast } = await ui('ui');
const checks = await ui('params-check');
const extra = await readMigrations('0010_admin_ops.sql');
const id = 'ca110001-aaaa-4bbb-8ccc-000000000001';
const oldId = 'ca110002-aaaa-4bbb-8ccc-000000000002';
const png = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')]);
const unavailable = () => Response.json({ ok: false, error: '模拟失败' }, { status: 503 });
const writes = [];
let env, inject;
function makeEnv(mode = 'd1') {
  return makeAccountEnv({ STRINGS_BUCKET: new MemoryR2(), ADMIN_TOKEN: 'local-only', STRINGS_PUBLIC_BASE: 'https://img.example.test',
    COMMUNITY_DB: storeDb(mode, extra), ACCOUNT_UID_RANGE: '10001-10100', ACCOUNT_SUBMISSION_CATALOG: 'production' });
}
async function dispatch(path, options) {
  const url = new URL(path, 'https://admin.example.test');
  assert.equal(url.origin, 'https://admin.example.test');
  const [, , , route, ...name] = url.pathname.split('/');
  const mod = { v2, community: legacy, feedback, 'feedback-decide': saveFeedback }[route];
  if (!mod) throw Error('未登记的请求 ' + url.pathname);
  const request = new Request(url, options);
  const context = { env, request, params: { path: name } };
  return (request.method === 'GET' ? mod.onRequestGet : mod.onRequestPost)(context);
}
beforeEach(() => {
  env = makeEnv();
  inject = () => {};
  resetQueue();
  resetState();
  checks.resetParamsCheck();
  nativeEditor.resetParamsRecheckMemo();
  // 旧审核入口和新版设备会话各自登录，测试时显式初始化两个客户端。
  nativeApi.setToken('local-only');
  setToken('local-only');
  toast('');
  writes.length = 0;
  globalThis.fetch = async (path, opts = {}) => {
    const body = opts.body && JSON.parse(opts.body);
    if (body) writes.push({ path, body });
    const send = () => dispatch(path, opts);
    return await inject(path, body, send) ?? send();
  };
});
afterEach(() => {
  restoreClock();
  toast('');
  delete globalThis.createImageBitmap;
  delete globalThis.OffscreenCanvas;
  delete globalThis.document;
  delete globalThis.CSS;
});

async function settle(until = () => !pendingSaves()) {
  for (let i = 0; i < 500; i++) {
    await tick();
    if (until()) return;
  }
  assert.fail('未等到后台完成操作');
}

test('重建失败后先清掉旧的已同步状态，超时和乱序响应都不恢复旧时间', async t => {
  const settings = await ui('pages/settings');
  t.after(() => settings.default.unmount());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reads = [];
  inject = path => {
    if (path.endsWith('/public-sync')) return new Promise(resolve => reads.push(resolve));
    if (path.endsWith('/rebuild')) return unavailable();
    return Response.json({ ok: true, items: [] });
  };
  const synced = () => Response.json({ ok: true, publicSync: { tracked: true, pending: false, publishedAt: 1000, changed: 0 } });
  settings.default.load();
  reads[0](synced());
  await settle(() => D.settings.rebuild?.tracked);
  settings.rebuild();
  await settle(() => reads.length === 2);
  assert.ok(!D.settings.rebuild, '重新核对期间不得显示上次成功的状态');
  assert.equal(D.settings.rebuildError, '');
  t.mock.timers.tick(20000);
  await tick();
  assert.ok(D.settings.rebuildError, '未收到响应也应提示核对失败');
  settings.default.load();
  reads[2](Response.json({ ok: true, publicSync: { tracked: true, pending: true, changed: 2, publishedAt: 1000 } }));
  await settle(() => D.settings.rebuild?.pending);
  reads[1](synced());
  await tick();
  assert.equal(D.settings.rebuild.changed, 2);
  assert.equal(D.settings.rebuildError, '');
});

test('不完整的同步进度不能显示成已同步', async t => {
  const settings = await ui('pages/settings');
  t.after(() => settings.default.unmount());
  inject = () => Response.json({ ok: true, publicSync: { tracked: true } });
  settings.default.load();
  await settle(() => D.settings.rebuild || D.settings.rebuildError);
  assert.ok(D.settings.rebuildError);
  assert.ok(!D.settings.rebuild);
});

async function seed(fields = {}, itemId = id) {
  const record = { id: itemId, title: '原题', prompt: 'first', status: 'pending', nsfw: false, createdAt: 100,
    images: ['a', 'b'].map(name => ({ key: 'community/img/' + itemId + '/' + name + '.webp',
      origKey: 'community/img/' + itemId + '/' + name + '.orig.png' })), ...fields };
  await writeRecord(env, 'community', itemId, null, { status: record.status, record });
  return record;
}
async function readReview() {
  const data = await get('submissions', { status: 'pending' });
  putItems(data.items);
  return sub(id);
}
async function published() {
  return (await (await env.STRINGS_BUCKET.get('community/community.json'))?.json())?.entries || [];
}
async function changeRecord(edit) {
  const found = await readRecord(env, 'community', id);
  await writeRecord(env, 'community', id, found, { status: found.status, record: edit(structuredClone(found.record)) });
}
function approveDraft() {
  drawer.open(id);
  Object.assign(S.drawerDraft, { title: '修改后的标题', nsfw: true });
  drawer.drawerAct('approve');
}

const styleProposal = (entryId, series = 'a'.repeat(32)) => ({
  refEntry: { codexId: 'artist_nai5_personal', entryId }, matched: true, series,
});
const styleVerdict = (entryId, series) => ({ decision: 'approve', applied: 'approve', mode: 'enforce',
  styleReview: styleProposal(entryId, series), images: [0,1].map(index => ({ index, outcome: 'approve', flags: [] })) });

test('纯配方从常规审核快捷键通过后只在对应词条展示', async () => {
  const review = await ui('pages/review');
  const moderation = { decision:'hold', styleReview:{ refEntry:styleProposal('a').refEntry, matched:true, level:'same' } };
  await seed({ moderation, title: '自己的标题' });
  Object.assign(S, { page: 'review', reviewTab: 'pending', reviewMode: 'focus', cursor: 0 });
  await review.loadList();
  const item = review.currentFocus();
  assert.equal(parts.originalStyle(item), true);
  const press = k => review.default.key({ key: k, preventDefault() {} }, k);
  parts.chooseDisplay(item, false);
  press('f');
  await settle();
  assert.equal(writes.length, 0);
  assert.equal(item.status, 'pending');
  press('a');
  await settle();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.edits.returnOnly, true);
  const [entry] = await published();
  assert.equal(entry.refEntry.entryId, 'a');
  assert.equal(entry.returnOnly, true);
  assert.equal(!!entry.featured, false);
  assert.equal('styleOriginal' in entry, false);
});

async function stylePair() {
  const user = await signInAs(env,'styles@example.com');
  const at = Date.now();
  const common = { accountByline:true, status:'approved', publishedAt:at, firstPublishedAt:at };
  await seed({ ...common, createdAt:at - 90*86400000, moderation:styleVerdict('a') });
  await seed({ ...common, createdAt:at, moderation:styleVerdict('b') },oldId);
  await linkSubmissions(env,[id,oldId],user.userId,'submit');
  S.reviewTab = 'styles';
  const { signal } = new AbortController();
  await styles.loadStyleCount(signal);
  assert.equal(styles.styleAlertCount(),1);
  await styles.loadStyleReviews(signal);
  return signal;
}

test('跨月投稿正常公开，查看不写稿，手工调整失败只回滚本篇，重试不会覆盖同组另一篇', async () => {
  const signal=await stylePair();
  const group=D.styles.shown[0];
  assert.deepEqual(styles.styleGroupRows(group).map(row=>row.id),[id,oldId]);
  assert.ok([id,oldId].every(key=>sub(key).status==='approved' && !sub(key).returnOnly));
  assert.deepEqual(writes,[]);
  const previous=sub(oldId).reviewVersion, first=sub(id).firstPublishedAt;
  inject=path=>path.endsWith('/update')?unavailable():undefined;
  parts.chooseDisplay(sub(id),true);
  assert.equal(sub(id).returnOnly,true);
  await settle();
  assert.equal(S.queue[0]?.state,'failed');
  assert.equal(styles.styleAlertCount(),1);
  assert.equal(sub(id).status,'approved');
  assert.ok(!sub(id).returnOnly&&!sub(id).refEntry);
  inject=()=>{};
  retry(S.queue[0].id);
  await settle();
  assert.ok(!S.queue.length&&sub(id).returnOnly&&sub(id).matchedStyle);
  assert.equal(styles.styleAlertCount(),0);
  assert.equal(styles.styleGroupRows(group).length,2,'本地仍可立即撤回选择');
  parts.chooseDisplay(sub(id),false);
  await settle();
  assert.equal(sub(id).firstPublishedAt,first);
  assert.equal(styles.styleAlertCount(),1);
  parts.chooseDisplay(sub(id),true);
  await settle();
  assert.equal(sub(oldId).reviewVersion,previous);
  assert.ok(writes.every(w=>w.body.id===id),'不向同组另一篇发请求');
  await styles.loadStyleReviews(signal);
  assert.deepEqual(D.styles.groups,[]);
});

test('提醒重读不使用旧正文，不跨分区，不混用已经变化的账号和构图', async () => {
  const signal=await stylePair();
  const group=D.styles.shown[0];
  const b=sub(oldId);
  for (const change of [{anonymous:true},{anonymizedAt:1},{authorUid:999999},{nsfw:true},{withdrawnAt:1},
    {status:'pending'},{status:'rejected'},{styleOriginal:styleProposal('b').refEntry},{moderation:styleVerdict('a')},
    {moderation:styleVerdict('b','b'.repeat(32))}]) {
    const before=Object.fromEntries(Object.keys(change).map(key=>[key,b[key]]));
    Object.assign(b,change);
    assert.deepEqual(styles.styleGroupRows(group),[]);
    Object.assign(b,before);
  }
  S.filter.nsfw='nsfw';
  await styles.loadStyleReviews(signal);
  assert.equal(D.styles.shown.length,0);
  S.filter.nsfw='';
  inject=path=>path.includes('style-reviews?ids=')?Response.json({ok:true,items:[]}):undefined;
  await styles.loadStyleReviews(signal);
  assert.equal(styles.styleGroupRows(D.styles.shown[0]).length,0);
  assert.ok(sub(id));
  assert.equal(writes.length,0);
});

test('公开稿被其他人修改后，提醒卡的旧选择不能覆盖新稿', async () => {
  await stylePair();
  const item=sub(id);
  await changeRecord(r=>({...r,prompt:'new prompt',moderation:null}));
  parts.chooseDisplay(item,true);
  await settle();
  assert.equal(sub(id).status,'approved');
  assert.equal(sub(id).prompt,'new prompt');
  assert.equal(parts.styleTarget(sub(id)),null);
  assert.equal(S.queue[0]?.stale,true);
  const entries=await published();
  assert.equal(entries.length,2);
  assert.ok(entries.every(s=>!s.returnOnly));
  assert.equal(entries.find(s=>s.id===id).prompt,'new prompt');
});

test('多画风提醒按组翻页，单篇和已在词条的返图不进入提醒', async () => {
  const { signal }=new AbortController();
  const user=await signInAs(env,'page@example.com');
  const keys=Array.from({length:21},(_,i)=>'ac100001-aaaa-4bbb-8ccc-'+String(i).padStart(12,'0'));
  for(const [i,key] of keys.entries()){
    const series=Math.floor(i/2).toString(16).padStart(32,'0');
    await seed({accountByline:true,createdAt:Date.now()-500000+i*1000,status:'approved',publishedAt:Date.now(),
      moderation:styleVerdict('page-'+i,series)},key);
  }
  await linkSubmissions(env,keys,user.userId,'submit');
  await styles.loadStyleReviews(signal);
  assert.equal(D.styles.groups.length,10);
  assert.ok(D.styles.shown.length<D.styles.groups.length);
  assert.deepEqual(D.styles.shown[0].ids,keys.slice(18,20));
  await styles.loadStyleReviews(signal,{more:true});
  assert.deepEqual(new Set(D.styles.shown.flatMap(group=>group.ids)),new Set(keys.slice(0,20)));
  assert.ok(D.styles.shown.every(group=>styles.styleGroupRows(group).length===2));
  assert.equal(writes.length,0);
});

test('N02 编辑和通过同一笔提交，失败后不发布，重试读回真实公开分区', async () => {
  await seed();
  await readReview();
  inject = (path, body) => body?.edits ? unavailable() : undefined;
  approveDraft();
  await settle();
  assert.equal((await published()).length, 0);
  assert.deepEqual(writes.map(w => w.path.split('/').at(-1)), ['approve']);
  assert.equal(sub(id).status, 'pending');
  assert.equal(S.queue.length, 1);
  assert.equal(S.queue[0].state, 'failed');
  inject = () => {};
  retry(S.queue[0].id);
  await settle();
  assert.deepEqual(writes[0], writes[1]);
  const [item] = await published();
  assert.deepEqual([item.title, item.nsfw, item.reviewVersion], ['修改后的标题', true, undefined]);
});
test('N02 同篇独立修改失败时，快捷键、批量均不得发布；其它稿仍可通过', async () => {
  await seed();
  await seed({}, oldId);
  const item = await readReview();
  inject = (path, body) => path.endsWith('/update') ? unavailable() : undefined;
  parts.runEdit(item, '分区', { nsfw: true });
  parts.runItemAction(item, 'feature');
  await settle();
  parts.runBatch([sub(id)], 'approve', { status: 'pending' });
  parts.runItemAction(sub(oldId), 'approve');
  await settle();
  assert.deepEqual((await published()).map(one => one.id), [oldId]);
  assert.equal(writes.filter(w => w.body.id === id || w.body.ids?.includes(id)).length, 1);
});
test('N02 提交后回执丢失只核对原版本结果，不重复通过', async () => {
  await seed();
  await readReview();
  inject = async (path, body, send) => {
    if (path.endsWith('/approve')) { await send(); throw Error('断线'); }
  };
  approveDraft();
  await settle();
  assert.equal(writes.length, 1);
  assert.equal(S.queue.length, 0);
  assert.equal(sub(id).status, 'approved');
  assert.equal((await published())[0].nsfw, true);
});
test('N02 后台列表、单篇与批量绑定同一次审阅，作者同状态改稿后拒绝过期通过', async () => {
  await seed();
  const item = await readReview();
  const version = item.reviewVersion;
  await changeRecord(record => ({ ...record, title: '新稿' }));
  const data = await post('submissions/batch', { ids: [id], action: 'approve', expectedReviewVersions: { [id]: version } });
  assert.equal(data.changed, 0);
  assert.equal(data.failed[0].status, 409);
  await assert.rejects(post('submissions/approve', { id, expectedReviewVersion: version }), { status: 409 });
  await assert.rejects(post('submissions/approve', { id }), { status: 409 });
  assert.equal((await published()).length, 0);
  assert.equal((await get('submission', { id })).item.title, '新稿');
});
test('N07 旧号码复用、缺少确认、过期、注销、稿件改动不能改归属；新确认仅关联目标账号', async () => {
  freezeClock();
  const a = await signInAs(env, 'alpha@example.com');
  const b = await signInAs(env, 'beta@example.com');
  const record = await seed({ status: 'approved' });
  const uid = 10001;
  const account = async number => (await get('account', { q: number })).account;
  const candidate = async () => (await get('link-candidates')).items.find(x => x.id === id);
  const previous = await account(uid);
  const selected = await candidate();
  const body = { uid, ids: [id], confirmation: previous.confirmation, expectedReviewVersions: { [id]: selected.reviewVersion } };
  await post('uid', { uid, to: 888, confirmation: previous.confirmation });
  await post('uid', { uid: 10002, to: uid, reuse: true, confirmation: (await account(10002)).confirmation });
  await assert.rejects(post('link', body), { status: 409 });
  await assert.rejects(post('link', { ...body, confirmation: undefined }), { status: 409 });
  await assert.rejects(post('uid', { uid, to: 666, confirmation: previous.confirmation }), { status: 409 });
  assert.equal(JSON.stringify(previous).includes(a.userId), false);
  const second = (await get('accounts', { q: uid, confirm: 1 })).items[0];
  assert.equal(JSON.stringify(second).includes(b.userId), false);
  body.confirmation = second.confirmation;
  advance(3600000);
  await assert.rejects(post('link', body), { status: 409 });
  body.confirmation = (await account(uid)).confirmation;
  await changeRecord(it => ({ ...it, title: '另一个标题' }));
  await assert.rejects(post('link', body), { status: 409 });
  body.expectedReviewVersions[id] = (await candidate()).reviewVersion;
  assert.equal((await account(uid)).uid, uid);
  assert.equal(env.USER_DB.rows('SELECT * FROM submission_owners').length, 0);
  assert.deepEqual((await post('link', body)).linked, [id]);
  assert.equal((await attachPublicAuthors(env, [record]))[0].authorUid, uid);
  assert.deepEqual((await get('account', { q: uid })).submissions.map(s => s.id), [id]);
  assert.equal(env.USER_DB.rows('SELECT user_id FROM submission_owners')[0].user_id, b.userId);
  await assert.rejects(post('unlink', { uid, id, confirmation: previous.confirmation }), { status: 409 });
  await post('unlink', { uid, id, confirmation: body.confirmation });
  env.USER_DB.sqlite.prepare("INSERT INTO account_deletions (user_id, mode) VALUES (?, 'anonymize')").run(b.userId);
  await assert.rejects(post('link', body), { status: 409 });
  assert.equal(env.USER_DB.rows('SELECT * FROM submission_owners').length, 0);
});
const campaign = title => ({ title, tag: title });
async function startTopic() {
  const topic = (await post('topic', { ...campaign('第一期'), revision: '' })).topic;
  D.plaza = { topic, tagged: 0 };
  inject = (path, body) => body ? unavailable() : undefined;
  plaza.saveTopic(campaign(''));
  await settle();
  assert.equal(S.queue[0].state, 'failed');
  inject = () => {};
  return { topic, failed: S.queue[0].id };
}
test('N14 新一期成功后，上一期关闭任务不能重放', async () => {
  const { failed } = await startTopic();
  plaza.saveTopic(campaign('第二期'));
  await settle();
  retry(failed);
  await settle();
  assert.equal((await get('topic')).topic.title, '第二期');
  assert.equal(S.queue.length, 0);
});
test('N14 未换期可重试一次，跨页换期先读回并拒绝重放', async () => {
  const { failed, topic } = await startTopic();
  retry(failed);
  retry(failed);
  await settle();
  assert.equal((await get('topic')).topic.title, '');
  assert.equal(writes.length, 3);
  const next = (await post('topic', { ...campaign('第一期'), revision: D.plaza.topic.revision })).topic;
  assert.notEqual(next.revision, topic.revision);
  D.plaza.topic = next;
  await post('topic', { ...campaign('第二期'), revision: next.revision });
  plaza.saveTopic(campaign(''));
  await settle();
  assert.equal((await get('topic')).topic.title, '第二期');
  assert.equal(D.plaza.topic.title, '第二期');
});
test('N22 首图、换封面、空值、缺字段、旧稿与作者及公开解析一致', () => {
  const fallback = { prompt: '整组', negative: '旧负面', characterPrompts: [{ label: '甲', prompt: '首图角色', negative: '' }] };
  for (const perImagePrompts of [true, false]) for (const coverIndex of [0, 1]) {
    const record = { ...fallback, perImagePrompts, coverIndex, images: [
      { file: 'a.png', rawTag: '第一张', characterPrompts: fallback.characterPrompts },
      { file: 'b.png', rawTag: '第二张', negative: '', characterPrompts: [] },
      { file: 'c.png' },
    ] };
    const draft = artworkDraft(env, record, true);
    record.images.forEach((image, index) => {
      const review = parts.promptsFor(record, index);
      const displayed = communityImagePrompts({ ...fallback, tags: record.prompt }, image);
      assert.deepEqual([review.prompt, review.negative, review.characters], [displayed.tags, displayed.negative, displayed.characterPrompts]);
      assert.deepEqual([review.prompt, review.negative, review.characters], [draft[index].prompt, draft[index].negative, draft[index].characterPrompts]);
    });
  }
});

const unverified = { source: 'NovelAI', via: 'stealth', verified: false };
const tagged = name => ({ key: 'community/img/' + id + '/' + name + '.webp', origKey: 'community/img/' + id + '/' + name + '.orig.png',
  params: unverified, rawTag: name, model: 'NAI' });
const adminCall = async (route, body) => {
  const res = await dispatch('/api/admin/community/' + route, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer local-only' },
    body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};
for (const mode of ['r2', 'd1']) test('N02/N23 旧审核端版本、原图键和调序保护 · ' + mode, async () => {
  env = makeEnv(mode);
  const record = { status: 'pending', id, prompt: 'a', perImagePrompts: true, images: [tagged('a'), tagged('b')] };
  if (mode === 'r2') await env.STRINGS_BUCKET.put('community/pending/' + id + '.json', JSON.stringify(record));
  else await seed(record);
  const before = (await adminCall('?status=pending')).data.items[0];
  const stale = { id, imageIndex: 0, origKey: before.images[0].origKey, params: { ...unverified, verified: true },
    expectedReviewVersion: before.reviewVersion };
  if (mode === 'r2') await adminCall('update', { id, edits: { title: '迁入权威记录' } });
  await changeRecord(it => ({ ...it, images: it.images.reverse() }));
  assert.equal((await adminCall('params', stale)).status, 409);
  assert.equal((await adminCall('approve', stale)).status, 409);
  const latest = (await adminCall('?status=pending')).data.items[0];
  assert.ok(latest.reviewVersion);
  assert.ok(before.reviewVersion);
  assert.notEqual(latest.reviewVersion, before.reviewVersion);
  assert.deepEqual(latest.images.map(im => im.params.verified), [false, false]);
  assert.equal((await adminCall('params', { ...stale, expectedReviewVersion: latest.reviewVersion })).status, 409);
  assert.equal((await adminCall('params', { ...stale, imageIndex: 1, expectedReviewVersion: undefined })).status, 409);
  const verified = await adminCall('params', { ...stale, imageIndex: 1, expectedReviewVersion: latest.reviewVersion });
  assert.equal(verified.status, 200);
  assert.deepEqual(verified.data.item.images.map(im => im.params.verified), [false, true]);
  assert.notEqual(verified.data.item.reviewVersion, latest.reviewVersion);
  const current = await adminCall('approve', { id, expectedReviewVersion: verified.data.item.reviewVersion, edits: { nsfw: true } });
  assert.equal(current.status, 200);
  assert.equal((await published())[0].nsfw, true);
});
function decodedImage() {
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1 });
  globalThis.OffscreenCanvas = class {
    getContext() { return { drawImage() {}, getImageData: () => ({ width: 1, height: 1, data: new Uint8Array(4) }) }; }
  };
}
test('N23 解码失败、过大与损坏数据保留标注，完整无参数图才可清除；多图逐项验证', async () => {
  await seed({ perImagePrompts: true, images: [tagged('a'), tagged('b')] });
  inject = path => path.includes('asset?') ? new Response(png) : undefined;
  const item = await readReview();
  globalThis.createImageBitmap = async () => { throw Error('解码失败'); };
  const check = async () => {
    checks.recheckParams(sub(id));
    await settle(() => !checks.checking.size && !pendingSaves());
  };
  await check();
  assert.equal(writes.length, 0);
  globalThis.createImageBitmap = async () => ({ width: 9000, height: 9000 });
  await check();
  assert.equal(writes.length, 0);
  assert.deepEqual(item.images.map(im => im.params.verified), [false, false]);
  assert.equal((await metadata.inspectImageParams(new Blob(['truncated']))).status, 'incomplete');
  decodedImage();
  await check();
  assert.equal(writes.length, 2);
  const latest = (await get('submission', { id })).item;
  assert.equal(latest.perImagePrompts, true);
  assert.deepEqual(latest.images.map(im => im.rawTag), ['a', 'b']);
  assert.deepEqual(latest.images.map(im => im.params), [null, null]);
  assert.notEqual(writes[0].body.expectedReviewVersion, writes[1].body.expectedReviewVersion);
  assert.deepEqual(writes.map(w => w.body.origKey), item.images.map(im => im.origKey));
});
test('N23 换图或管理员退出，迟到的解码和保存回执不能更新新图', async () => {
  await seed({ images: [tagged('a')] });
  decodedImage();
  let release;
  inject = path => path.includes('asset?') ? new Promise(resolve => { release = () => resolve(new Response(png)); }) : undefined;
  checks.recheckParams(await readReview());
  await settle(() => !!release);
  setToken('another');
  checks.resetParamsCheck();
  release();
  await tick(); await tick();
  assert.equal(writes.length, 0);
  setToken('local-only');
  release = null;
  inject = async (path, body, send) => {
    if (path.includes('asset?')) return new Response(png);
    if (body) {
      const reply = await send();
      return new Promise(resolve => { release = () => resolve(reply); });
    }
  };
  checks.recheckParams(sub(id));
  await settle(() => !!release);
  await changeRecord(it => ({ ...it, images: [tagged('new')] }));
  const replaced = await readReview();
  release();
  await settle();
  assert.equal(sub(id).images[0].origKey, replaced.images[0].origKey);
  assert.equal(sub(id).images[0].params.verified, false);
});
async function prepareFeedback() {
  const record = { id, status: 'pending', type: 'site_bug', description: '合成反馈', progressStatus: 'unread', createdAt: 50 };
  await writeRecord(env, 'feedback', id, null, { status: 'pending', record });
  await inbox.default.load();
  inbox.syncSelection();
  Object.assign(S.fbDraft, { reply: '保留草稿', public: true });
}
for (const reply of ['', '{"ok":', '{}', '{"ok":true}', '{"ok":true,"item":{"id":"other"}}', 'null']) {
  test('B13 未写入、异常回执保留草稿和离页提醒 · ' + JSON.stringify(reply), async () => {
    await prepareFeedback();
    inject = (path, body) => body ? new Response(reply) : undefined;
    inbox.actions.save();
    inbox.syncSelection();
    await settle();
    assert.equal(S.queue[0]?.state, 'failed');
    assert.equal(S.fbDraft.reply, '保留草稿');
    assert.equal(writes.length, 1);
    assert.doesNotMatch(notice.value, /^已保存/);
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    assert.equal(leave.defaultPrevented, true);
    assert.equal((await get('feedback', { status: 'pending' })).items[0].adminReply, '');
    inject = () => {};
    retry(S.queue[0].id);
    await settle();
    assert.equal(S.queue.length, 0);
    assert.equal((await get('feedback', { status: 'pending' })).items[0].adminReply, '保留草稿');
  });
}
test('B13 反馈跨组写入后丢回执，按 ID 读回确切进度、可见性和回复，不补写', async () => {
  await prepareFeedback();
  S.fbDraft.progress = 'completed';
  inject = async (path, body, send) => {
    if (body) { await send(); throw Error('断线'); }
  };
  inbox.actions.save();
  await settle();
  assert.equal(writes.length, 1);
  assert.equal(S.queue.length, 0);
  const saved = (await get('feedback', { status: 'resolved' })).items[0];
  assert.deepEqual([saved.adminReply, saved.publicVisible, saved.progressStatus], ['保留草稿', true, 'completed']);
  assert.equal(D.feedback.get('resolved').items[0].editVersion, saved.editVersion);
});
test('N02 先保存后继续输入，第二次操作继承已确认版本和新草稿', async () => {
  await seed({ anonymous: true });
  const item = await readReview();
  drawer.open(id);
  S.drawerDraft.title = '第一次保存';
  drawer.saveEdits(item);
  Object.assign(S.drawerDraft, { title: '继续输入', nsfw: true });
  drawer.drawerAct('approve');
  await settle();
  assert.equal(writes.length, 1);
  assert.equal(S.drawerDraft.title, '继续输入');
  assert.equal(sub(id).title, '第一次保存');
  assert.notEqual(sub(id).reviewVersion, item.reviewVersion);
  assert.equal(S.drawerDraft.reviewVersion, sub(id).reviewVersion);
  drawer.drawerAct('approve');
  await settle();
  const [entry] = await published();
  assert.equal(writes.length, 2);
  assert.notEqual(writes[0].body.expectedReviewVersion, writes[1].body.expectedReviewVersion);
  assert.deepEqual([entry.title, entry.nsfw, entry.anonymous, entry.submitter], ['继续输入', true, true, '']);
});
test('N02 退回和编辑同一笔写入，字段校验失败不退回', async () => {
  await seed();
  const item = await readReview();
  await assert.rejects(post('submissions/reject', { id, expectedReviewVersion: item.reviewVersion,
    edits: { title: '无效', prompt: '' }, publicReason: '请核对' }), { status: 400 });
  const original = (await get('submission', { id })).item;
  assert.equal(original.status, 'pending');
  assert.equal(original.reviewVersion, item.reviewVersion);
  const { item: saved } = await post('submissions/reject', { id, expectedReviewVersion: item.reviewVersion,
    edits: { title: '退回标题', nsfw: true }, publicReason: '请核对' });
  assert.deepEqual([saved.status, saved.nsfw, saved.title, saved.publicReason], ['rejected', true, '退回标题', '请核对']);
  assert.equal(saved.reviewVersion, (await get('submission', { id })).item.reviewVersion);
});
test('N02 恢复为公开态和批量恢复也必须检查版本', async () => {
  await seed({ status: 'deleted' });
  await assert.rejects(post('submissions/restore', { id, targetStatus: ' approved ' }), { status: 409 });
  await assert.rejects(post('submissions/batch', { action: 'restore', ids: [id], toStatus: 'approved' }), { status: 409 });
  assert.equal((await published()).length, 0);
});
test('N14 内容 ETag 相同的同名新一期也要换版本，旧确认和缺版本都不得关闭', async () => {
  env.STRINGS_BUCKET.createEtag = raw => createHash('sha256').update(raw).digest('hex');
  const first = (await post('topic', { ...campaign('同名'), revision: '' })).topic;
  const other = (await post('topic', { ...campaign(''), revision: first.revision })).topic;
  const next = (await post('topic', { ...campaign('同名'), revision: other.revision })).topic;
  assert.notEqual(next.revision, first.revision);
  await assert.rejects(post('topic', { ...campaign(''), revision: first.revision }), { status: 409 });
  await assert.rejects(post('topic', campaign('')), { status: 409 });
  assert.equal((await get('topic')).topic.revision, next.revision);
});
test('N23 旧审核页复检失败不写，调序或重新登录时丢弃在途结果', async () => {
  const original = await seed({ images: [tagged('a'), tagged('b')], perImagePrompts: true });
  const [item] = (await nativeApi.getCommunity('pending')).items;
  const isAsset = path => path.includes('asset?');
  inject = path => isAsset(path) ? new Response(png) : undefined;
  globalThis.createImageBitmap = async () => { throw Error('解码失败'); };
  await nativeEditor.verifyPendingParams(item);
  assert.equal(writes.length, 0);
  decodedImage();
  let release;
  inject = path => isAsset(path) ? new Promise(resolve => { release = () => resolve(new Response(png)); }) : undefined;
  const late = nativeEditor.verifyPendingParams(item);
  await settle(() => !!release);
  item.images.reverse();
  release();
  await late;
  assert.equal(writes.length, 0);
  item.images.reverse();
  release = null;
  const previous = nativeEditor.verifyPendingParams(item);
  await settle(() => !!release);
  nativeEditor.resetParamsRecheckMemo();
  release();
  await previous;
  assert.equal(writes.length, 0);
  globalThis.CSS = { escape: String };
  globalThis.document = { querySelector: () => null };
  inject = path => isAsset(path) ? new Response(png) : undefined;
  await nativeEditor.verifyPendingParams(item);
  assert.deepEqual(writes.map(w => w.body.origKey), original.images.map(im => im.origKey));
  assert.equal(item.reviewVersion, (await get('submission', { id })).item.reviewVersion);
  assert.deepEqual(item.images.map(im => im.params), [null, null]);
});
for (const mode of ['r2', 'd1']) test('B13 旧审核页拒绝空回执，落库后断线只读回 · ' + mode, async () => {
  env = makeEnv(mode);
  const record = { id, status: 'pending', type: 'site_bug', description: '旧审核合成反馈', progressStatus: 'unread', createdAt: 20 };
  await writeRecord(env, 'feedback', id, null, { status: 'pending', record });
  const apply = () => nativeApi.updateFeedback(id, 'pending', 'completed', '原生页', true, '');
  inject = (path, body) => body ? new Response('') : undefined;
  await assert.rejects(apply(), /未确认/);
  assert.equal((await readRecord(env, 'feedback', id)).status, 'pending');
  inject = async (path, body, send) => {
    if (body) { await send(); throw Error('已写入但断线'); }
  };
  const reply = await apply();
  assert.deepEqual([reply.item.adminReply, reply.item.status, reply.publicSynced], ['原生页', 'resolved', true]);
  assert.equal(writes.length, 2);
});
test('B13 成功外壳下的旧版本和缺少逐条回执仍需核对', async () => {
  await seed();
  const item = await readReview();
  inject = (path, body) => body ? Response.json({ ok: true, item: { id, status: 'approved' } }) : undefined;
  parts.runItemAction(item, 'approve');
  await settle();
  assert.equal((await published()).length, 0);
  assert.equal(sub(id).status, 'pending');
  assert.equal(S.queue[0]?.state, 'failed');
});

test('N02 权威已写、公开同步失败，显式重试修复公开列表后核对同一份审阅结果', async () => {
  await seed();
  await readReview();
  const bucket = env.STRINGS_BUCKET;
  const originalPut = bucket.put.bind(bucket);
  let failed = 0;
  bucket.put = async (key, ...args) => {
    if (key === 'community/community.json' && !failed++) throw Error('模拟公开投影瞬时失败');
    return originalPut(key, ...args);
  };
  approveDraft();
  await settle();
  assert.equal(S.queue[0]?.state, 'failed');
  assert.equal((await published()).length, 0);
  const approved = (await get('submission', { id })).item;
  assert.equal(approved.status, 'approved');
  retry(S.queue[0].id);
  await settle();
  assert.equal((await published())[0].title, '修改后的标题');
  assert.equal(S.queue.length, 0);
  assert.equal(sub(id).reviewVersion, approved.reviewVersion);
  assert.equal(sub(id).status, 'approved');
});
test('B13 反馈确已写入、网关改回 503 时只读回，不补写', async () => {
  await prepareFeedback();
  inject = async (path, body, send) => {
    if (body) { await send(); return unavailable(); }
  };
  inbox.actions.save();
  await settle();
  assert.equal(S.queue.length, 0);
  assert.equal(writes.length, 1);
  const saved = (await get('feedback', { status: 'pending' })).items[0];
  assert.equal(saved.adminReply, '保留草稿');
  assert.equal(S.fbDraft.editVersion, saved.editVersion);
});
test('N14 管理员切换后旧话题回执不能用新会话继续核对', async () => {
  const topic = (await post('topic', { ...campaign('上一期'), revision: '' })).topic;
  D.plaza = { topic, tagged: 0 };
  let release, reads = 0;
  inject = (path, body) => {
    if (body) return new Promise(resolve => { release = () => resolve(unavailable()); });
    reads++;
    return Response.json({ ok: true, topic: { ...campaign('下一期'), revision: 'other' } });
  };
  plaza.saveTopic(campaign(''));
  await settle(() => !!release);
  resetQueue();
  setToken('new-session');
  release();
  await tick(); await tick();
  assert.equal(reads, 0);
});

for (const mode of ['outage', 'lost', 'changed', 'hidden', 'readback-failed']) {
  test('N02 批量通过真实重试和逐篇读回 · ' + mode, async () => {
    await seed();
    await seed({}, oldId);
    await readReview();
    const bucket = env.STRINGS_BUCKET;
    const put = bucket.put.bind(bucket);
    let blocked = mode !== 'lost';
    bucket.put = (key, ...args) => {
      if (blocked && key === 'community/community.json') throw Error('测试公开列表中断');
      return put(key, ...args);
    };
    if (mode === 'changed') await changeRecord(record => ({ ...record, title: '作者另存', nsfw: true }));
    if (mode === 'lost') inject = async (path, body, send) => {
      if (body) { await send(); return new Response(''); }
    };
    parts.runBatch([sub(id), sub(oldId)], 'approve', { status: 'pending' });
    await settle();
    if (blocked) {
      assert.equal(S.queue[0]?.state, 'failed');
      blocked = false;
      if (mode === 'hidden') await post('submissions/unpublish', { id, expectedReviewVersion: 'r2' });
      if (mode === 'readback-failed') inject = (path, body) => !body ? unavailable() : undefined;
      retry(S.queue[0].id);
      await settle();
      if (mode === 'readback-failed') {
        assert.equal(S.queue[0]?.state, 'failed', '无法核对的项目仍须保留');
        inject = () => {};
        retry(S.queue[0].id);
        await settle();
      }
    }
    for (const key of [id, oldId]) {
      const actual = (await get('submission', { id: key })).item;
      assert.deepEqual([sub(key).status, sub(key).title, sub(key).reviewVersion, sub(key).nsfw],
        [actual.status, actual.title, actual.reviewVersion, actual.nsfw]);
    }
    assert.equal(S.queue.length, 0);
    assert.equal((await published()).length, ['hidden', 'changed'].includes(mode) ? 1 : 2);
    assert.equal(sub(oldId).status, 'approved');
    assert.equal(sub(oldId).reviewVersion, 'r2');
    if (mode === 'changed') assert.deepEqual([sub(id).status, sub(id).title], ['pending', '作者另存']);
    if (mode === 'hidden') assert.equal(sub(id).status, 'hidden');
    if (mode === 'lost') assert.equal(writes.length, 1);
    assert.doesNotMatch(notice.value, /未保存|未确认/);
    if (mode === 'changed' || mode === 'hidden') assert.match(notice.value, /1 篇没有通过/);
  });
}
for (const mode of ['changed', 'purged', 'claimed', 'reassigned']) {
  test('N07 关联写入前后发生变化，只撤回本次新插入的归属 · ' + mode, async () => {
    freezeClock();
    const actor = await signInAs(env, 'link-admin@example.com');
    const other = await signInAs(env, 'other-author@example.com');
    await seed();
    const account = (await get('account', { q: 10001 })).account;
    const item = await readReview();
    const db = env.USER_DB;
    const batch = db.batch.bind(db);
    let interleaved = false;
    db.batch = async statements => {
      if (interleaved || !statements.some(q => q.sql.includes('INSERT INTO submission_owners'))) return batch(statements);
      interleaved = true;
      if (mode === 'purged') {
        const old = await readRecord(env, 'community', id);
        await writeRecord(env, 'community', id, old, { status: 'pending', deleted: true });
      } else await changeRecord(record => ({ ...record, title: '插入前改稿' }));
      if (mode === 'claimed') db.sqlite.prepare("INSERT INTO submission_owners (submission_id,user_id,linked_at,via,catalog) VALUES (?,?,?,'claim','production')")
        .run(id, actor.userId, Date.now());
      const reply = await batch(statements);
      if (mode === 'reassigned') db.sqlite.prepare("UPDATE submission_owners SET user_id=?,via='claim' WHERE submission_id=?").run(other.userId, id);
      return reply;
    };
    const response = await dispatch('/api/admin/v2/link', { method: 'POST', headers: { authorization: 'Bearer local-only' },
      body: JSON.stringify({ uid: 10001, confirmation: account.confirmation, ids: [id], expectedReviewVersions: { [id]: item.reviewVersion } }) });
    const result = await response.json();
    assert.ok(interleaved);
    assert.ok(response.status === 409 || (response.ok && !result.linked.length && result.blocked.length));
    const owners = db.rows('SELECT user_id,via FROM submission_owners WHERE submission_id=?', id);
    if (mode === 'claimed') assert.deepEqual(owners, [{ user_id: actor.userId, via: 'claim' }]);
    else if (mode === 'reassigned') assert.deepEqual(owners, [{ user_id: other.userId, via: 'claim' }]);
    else assert.deepEqual(owners, []);
  });
}
test('N02 原生旧管理接口拒绝漏版本的通过、批量和重新上架', async () => {
  await seed();
  await seed({ status: 'hidden' }, oldId);
  for (const [route, body] of [['approve', { id }], ['publish', { id: oldId }], ['batch', { action: 'approve', ids: [id] }]]) {
    const result = await adminCall(route, body);
    assert.equal(result.status, 409);
    assert.match(result.data.error, /刷新/);
  }
  assert.equal((await published()).length, 0);
});
test('B13 同一篇旧回执、旧参数、旧话题不能冒充新写入', async () => {
  const { checkSubmission } = await import('../site/assets/admin/save-results.js');
  const record = { id, status: 'pending', reviewVersion: 'r1', title: 'old', nsfw: false,
    images: [{ origKey: 'origin.png', params: unverified }] };
  const body = { id, expectedReviewVersion: 'r1' };
  const cases = [
    ['approve', { ...body, edits: { title: 'new' } }, { item: { ...record, status: 'approved', reviewVersion: 'r2' } }],
    ['update', { ...body, edits: { nsfw: true } }, { item: record }],
    ['params', { ...body, imageIndex: 0, origKey: 'origin.png', params: null }, { item: record }],
    ['topic', { title: 'new', tag: 'new', revision: 'old' }, { topic: { title: 'old', tag: 'old', revision: 'old' } }],
  ];
  for (const [action, request, data] of cases) assert.throws(() => checkSubmission(action, request, { ok: true, ...data }), /未确认/);
});

for (const action of ['update', 'params', 'params-refresh']) {
  test('N02/N23 公开稿同状态修改后同步失败，重试修复公开列表和管理页 · ' + action, async () => {
    await seed({ status: 'approved', images: [tagged('a')] });
    await rebuildCommunity(env);
    putItems([(await get('submission', { id })).item]);
    const bucket = env.STRINGS_BUCKET;
    const put = bucket.put.bind(bucket);
    let blocked = true;
    bucket.put = (key, ...args) => {
      if (blocked && key === 'community/community.json') throw Error('测试公开列表中断');
      return put(key, ...args);
    };
    if (action.startsWith('params')) {
      decodedImage();
      inject = path => path.includes('asset?') ? new Response(png) : undefined;
      checks.recheckParams(sub(id));
    } else parts.runEdit(sub(id), '分区', { nsfw: true });
    await settle(() => !checks.checking.size && !pendingSaves());
    assert.equal(S.queue[0]?.state, 'failed');
    assert.equal((await get('submission', { id })).item.reviewVersion, 'r2');
    const prior = (await published())[0];
    if (action === 'update') assert.ok(!prior.nsfw);
    else assert.ok(prior.images[0].params);
    if (action === 'params-refresh') putItems([(await get('submission', { id })).item]);
    blocked = false;
    retry(S.queue[0].id);
    await settle();
    const actual = (await published())[0];
    if (action === 'update') assert.deepEqual([actual.nsfw, sub(id).nsfw], [true, true]);
    else assert.ok(!actual.images[0].params && !sub(id).images[0].params);
    assert.equal(S.queue.length, 0);
    assert.equal(sub(id).reviewVersion, 'r2');
    assert.equal((await get('submission', { id, checkPublic: 1 })).publicSynced, true);
  });
}
test('N02 勾选后列表刷新，同状态新版本必须重新勾选', async () => {
  const review = await ui('pages/review');
  S.page = 'review';
  await seed();
  await seed({}, oldId);
  await review.loadList();
  for (const key of [id, oldId]) S.selected.add(key);
  await changeRecord(record => ({ ...record, title: '另存的作品' }));
  await review.loadList();
  assert.equal(sub(id).reviewVersion, 'r2');
  assert.deepEqual([...S.selected], [oldId]);
  review.batchDo('approve');
  await settle();
  assert.deepEqual((await published()).map(one => one.id), [oldId]);
});

test('N02 审核丢回执后按规范化结果确认，失效返图来源只在公开投影隐藏', async () => {
  await seed({ returnSourceIds: ['01234567'], returnUpdatedAt: 100 });
  const item = await readReview();
  inject = async (path, body, send) => {
    if (body) { await send(); return new Response(''); }
  };
  parts.runItemAction(item, 'approve', { edits: { title: '  新   标题 ', tags: ['a', 'a', ' b '] } });
  await settle();
  assert.equal(S.queue.length, 0);
  assert.deepEqual([sub(id).title, sub(id).tags, sub(id).returnSourceIds], ['新 标题', ['a', 'b'], ['01234567']]);
  assert.equal((await published())[0].returnSourceIds, undefined);
  assert.equal((await get('submission', { id, checkPublic: 1 })).publicSynced, true);
});
test('N07 关联及解除后在原列表立即显示当前真实署名', async () => {
  const dialog = await ui('pages/link-dialog');
  const accounts = await ui('pages/accounts');
  const { byline } = await ui('ui');
  await signInAs(env, 'ui@example.com');
  await seed({ anonymous: true });
  const item = await readReview();
  const { account } = await get('account', { q: 10001 });
  Object.assign(dialog.link, { active: true, step: 2, from: 'sub', account, picked: new Map([[id, item]]) });
  assert.equal(byline(item), '匿名');
  dialog.confirmLink();
  await settle();
  assert.equal(sub(id).owner.uid, 10001);
  assert.equal(byline(sub(id)), byline((await get('submission', { id })).item));
  D.account = await get('account', { q: 10001 });
  globalThis.confirm = () => true;
  try { accounts.unlink(id); } finally { delete globalThis.confirm; }
  await settle();
  assert.equal(sub(id).owner, null);
  assert.equal(byline(sub(id)), '匿名');
  assert.equal(byline(sub(id)), byline((await get('submission', { id })).item));
});

for (const mode of ['changed', 'purged', 'network']) {
  test('N07 关联已提交但回执丢失时不撤回、不重复提交，要求刷新核对 · ' + mode, async () => {
    const dialog = await ui('pages/link-dialog');
    const actor = await signInAs(env, 'uncertain@example.com');
    await seed();
    const item = await readReview();
    const { account } = await get('account', { q: 10001 });
    const db = env.USER_DB;
    const batch = db.batch.bind(db);
    let deletes = 0;
    db.batch = async statements => {
      if (statements.some(q => q.sql.includes('DELETE FROM submission_owners'))) deletes++;
      if (mode === 'network' || !statements.some(q => q.sql.includes('INSERT INTO submission_owners'))) return batch(statements);
      const old = await readRecord(env, 'community', id);
      await writeRecord(env, 'community', id, old, { status: 'pending', ...(mode === 'purged' ?
        { deleted: true } : { record: { ...old.record, title: '并行改稿' } }) });
      await batch(statements);
      throw Error('提交后没有收到回执');
    };
    let raw;
    inject = async (path, body, send) => {
      if (!body) return;
      const response = await send();
      if (mode === 'network') throw Error('断开连接');
      raw = await response.clone().json();
      return response;
    };
    Object.assign(dialog.link, { active: true, step: 2, from: 'sub', account, picked: new Map([[id, item]]) });
    dialog.confirmLink();
    await settle();
    const message = '关联结果未确认，请刷新账号归属再操作';
    if (mode !== 'network') assert.equal(raw.error, message);
    assert.equal(S.queue[0]?.error, message);
    assert.equal(S.queue[0].stale, true);
    retry(S.queue[0].id);
    await settle();
    assert.equal(deletes, 0);
    assert.equal(writes.length, 1);
    assert.equal(db.rows('SELECT user_id FROM submission_owners WHERE submission_id=?', id)[0].user_id, actor.userId);
  });
}

test('N02 原生审核页重新读取列表时也只保留原版本勾选', async () => {
  const { state, setCommunityItems } = await import('../site/assets/admin/state.js');
  await seed();
  await seed({}, oldId);
  state.items = (await nativeApi.getCommunity('pending')).items;
  state.selectedIds = new Set([id, oldId]);
  state.lastSelectedId = id;
  await changeRecord(record => ({ ...record, title: '另存的作品' }));
  setCommunityItems((await nativeApi.getCommunity('pending')).items);
  assert.deepEqual([...state.selectedIds], [oldId]);
  assert.equal(state.lastSelectedId, '');
});

for (const action of ['approve', 'publish']) test('N02 旧 R2 无日期重审稿先补历史标记再审批 · ' + action, async () => {
  env = makeEnv('r2');
  await seed({ previousStatus: 'approved', ownerDigest: 'legacy' });
  const key = 'community/records/' + id + '.json';
  const object = await env.STRINGS_BUCKET.get(key);
  await env.STRINGS_BUCKET.put(key, JSON.stringify({ ...await object.json(), version: 2 }), { customMetadata: object.customMetadata });
  const item = (await nativeApi.getCommunity('pending')).items[0];
  assert.equal(item.reviewVersion, 'r1');
  const result = await nativeApi.mutateCommunity(action, { id, expectedReviewVersion: item.reviewVersion });
  assert.equal(result.item.reviewVersion, 'r3');
  assert.equal((await nativeApi.getCommunity('approved')).items[0].reviewVersion, 'r3');
  assert.equal((await published())[0].firstPublishedAt, 0);
});

test('N02 单篇重试时稿件已经被别人改稿并下架，以最新状态为准', async () => {
  await seed();
  const item = await readReview();
  const bucket = env.STRINGS_BUCKET;
  const put = bucket.put.bind(bucket);
  bucket.put = (key, ...args) => {
    if (key === 'community/community.json') throw Error('模拟同步失败');
    return put(key, ...args);
  };
  parts.runItemAction(item, 'approve');
  await settle();
  assert.equal(S.queue[0]?.state, 'failed');
  bucket.put = put;
  await post('submissions/unpublish', { id, expectedReviewVersion: 'r2', edits: { title: '下架新版' } });
  retry(S.queue[0].id);
  await settle();
  assert.deepEqual([sub(id).reviewVersion, sub(id).title, sub(id).status], ['r3', '下架新版', 'hidden']);
  assert.equal(S.queue[0]?.stale, true);
  assert.equal((await published()).length, 0);
});

test('N23 复检失败后切页发现原图已更换，不能重发旧结果', async () => {
  await seed({ images: [tagged('a')] });
  await readReview();
  decodedImage();
  inject = (path, body) => path.includes('asset?') ? new Response(png) : body ? unavailable() : undefined;
  checks.recheckParams(sub(id));
  await settle(() => !checks.checking.size && !pendingSaves());
  assert.equal(S.queue[0]?.state, 'failed');
  await changeRecord(record => ({ ...record, images: [tagged('b')] }));
  await readReview();
  inject = () => {};
  retry(S.queue[0].id);
  await settle();
  assert.equal(S.queue[0]?.stale, true);
  assert.equal(writes.length, 1);
  assert.equal(sub(id).images[0].origKey, tagged('b').origKey);
  assert.equal((await get('submission', { id })).item.images[0].params.verified, false);
});
