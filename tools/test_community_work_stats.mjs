// 真实处理函数 + 内存 D1。公开卡片与作者回执共用累计数，不查生产。
import assert from 'node:assert/strict';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { callHandler, makeAccountEnv, signInAs, ORIGIN } from './account-test-harness.mjs';
import { writeRecord } from '../functions/_store.js';
import { linkSubmissions } from '../functions/_account-submissions.js';
import { submissionIdentity } from '../functions/_community-owner.js';
import { writeNsfwZoneSettings } from '../functions/_community-hub.js';
import { onRequestPost as post } from '../functions/api/community-work-stats.js';
import { countWorkEvents } from '../functions/_work-stats.js';
import { onRequestPost as owner } from '../functions/api/community-owner.js';
import { onRequestGet as list } from '../functions/api/account/submissions.js';
import { onRequestGet as feed } from '../functions/api/community.js';
import { initWorkStats } from '../site/assets/community/work-stats.js';
import { makeItem } from '../submissions-ui/src/model.js';

const sql = await readMigrations('0012_community_work_stats.sql');
const db = storeDb('d1', sql);
const env = makeAccountEnv({ COMMUNITY_DB: db, SITE_METRICS_ENABLED: 'true',
  STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: ORIGIN + '/r2' });
const identity = await submissionIdentity();
const id = identity.id;
const hidden = crypto.randomUUID(), flagged = crypto.randomUUID(), pending = crypto.randomUUID();
const guest = key => owner({ env, request: new Request(ORIGIN + '/api/community-owner', {
  method: 'POST', headers: { authorization: 'Bearer ' + key }, body: JSON.stringify({ id, action: 'status' }),
}) });
const read = async () => (await (await guest(identity.token)).json()).workStats;
const seed = (id, status, extra = {}) => writeRecord(env, 'community', id, null, { status,
  record: { id, title: 'test', prompt: 'test', createdAt: Date.now(), ownerDigest: identity.digest,
    images: [{ file: '/r2/community/img/demo.jpg' }], ...extra } });
await seed(id, 'approved');
await seed(hidden, 'hidden');
await seed(pending, 'pending');
await seed(flagged, 'approved', { images: [{ file: '/r2/community/img/demo.jpg', label: 'nsfw' }] });
const send = (events, headers = {}, target = env) => post({ env: target, request: new Request(ORIGIN + '/api/community-work-stats', {
  method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers }, body: JSON.stringify(events),
}) });
const view = { id, kind: 'view' }, copy = { id, kind: 'copy' };
assert.deepEqual(await read(), { views: 0, copies: 0 });
assert.equal((await guest('a'.repeat(64))).status, 403);
for (const events of [[], [{ ...view, count: 99 }], [view, { id, kind: 'like' }], Array(17).fill(view),
  [{ id: 'bad', kind: 'view' }], [null], { events: [view] }]) assert.equal((await send(events)).status, 400);
assert.equal((await send(['x'.repeat(2050)])).status, 413);
assert.equal((await send([copy], { origin: 'https://elsewhere.example' })).status, 403);
assert.equal((await send([copy], { 'content-type': 'text/plain' })).status, 415);
await send([copy], { dnt: '1' });
await send([copy], { 'sec-gpc': '1' });
await send([copy], {}, { ...env, SITE_METRICS_ENABLED: 'false' });
assert.deepEqual(await read(), { views: 0, copies: 0 });
const batch = [view, copy, copy, ...[hidden, pending, flagged, crypto.randomUUID()].map(id => ({ id, kind: 'view' }))];
assert.equal((await send(batch)).status, 204);
assert.deepEqual(await read(), { views: 1, copies: 2 });
assert.equal(db.rows('SELECT * FROM community_work_stats').length, 1);
await writeNsfwZoneSettings(env.STRINGS_BUCKET, true);
await send([{ id: flagged, kind: 'view' }]);
assert.equal(db.rows('SELECT views FROM community_work_stats WHERE submission_id = ?', flagged)[0].views, 1);
const alice = await signInAs(env, 'stats@example.test');
await linkSubmissions(env, [id], alice.userId, 'admin');
const response = await callHandler(list, env, '/api/account/submissions', { method: 'GET', cookie: alice.cookie });
assert.deepEqual(response.body.submissions[0].workStats, { views: 1, copies: 2 });
const others = Array.from({ length: 132 }, () => ({ id: crypto.randomUUID() }));
await env.STRINGS_BUCKET.put('community/community.json', JSON.stringify({
  entries: [{ id }, { id: flagged, nsfw: true }, ...others],
}));
async function publicRows(query = '?view=public') {
  const res = await feed({ env, request: new Request(ORIGIN + '/api/community' + query) });
  assert.equal(res.status, 200);
  return (await res.json()).entries;
}
const published = await publicRows();
assert.equal(published.length, others.length + 2);
assert.deepEqual(published[0].workStats, response.body.submissions[0].workStats);
assert.deepEqual(published[1].workStats, { views: 1, copies: 0 });
assert.deepEqual(published.at(-1).workStats, { views: 0, copies: 0 });
assert.doesNotMatch(JSON.stringify(published), /minute_events|submission_id|ownerDigest/);
await writeNsfwZoneSettings(env.STRINGS_BUCKET, false);
assert.ok(!(await publicRows()).some(row => row.id === flagged));
assert.deepEqual((await publicRows(''))[0].workStats, await read());
env.SITE_METRICS_ENABLED = 'false';
assert.ok((await publicRows()).every(row => !('workStats' in row)));
env.SITE_METRICS_ENABLED = 'true';
const item = (status, workStats) => makeItem({ id, createdAt: 1 }, new Map([[id, { status, workStats }]]), { entries: new Map() }, false);
assert.equal(item('approved', undefined).workStats, null);
assert.equal(item('pending', await read()).workStats, null);
assert.deepEqual(item('approved', await read()).workStats, { views: 1, copies: 2 });
const nextMinute = Date.now() + 60000;
await Promise.all(Array.from({ length: 16 }, () => countWorkEvents(env, Array(16).fill(copy), nextMinute)));
assert.deepEqual(await read(), { views: 1, copies: 242 });
await countWorkEvents(env, [view], nextMinute + 60000);
assert.deepEqual(await read(), { views: 2, copies: 242 });
env.COMMUNITY_DB = storeDb('d1');
await seed(id, 'approved');
assert.equal(await read(), undefined);
assert.ok((await publicRows()).every(row => !('workStats' in row)));
assert.equal((await send([view])).status, 503);

// 前端只发明确的查看和复制。重绘、翻同套图、切到普通书、统计关停都不多记。
const host = new EventTarget(), doc = new EventTarget(), sent = [];
Object.assign(host, { document: doc, setTimeout: () => 1, clearTimeout() {},
  async fetch(url, options) {
    sent.push({ url, options });
    throw Error('offline');
  } });
let allowed = true;
initWorkStats(host, () => allowed);
const open = communityId => doc.dispatchEvent(new CustomEvent('lightbox:rendered', { detail: { entry: { communityId } } }));
const flush = () => host.dispatchEvent(new Event('pagehide'));
open(id); open(id);
doc.dispatchEvent(new CustomEvent('community:prompt-copied', { detail: id }));
doc.dispatchEvent(new Event('community:clear-detail'));
open(id); open(null); open(id); flush(); flush();
assert.equal(sent.length, 1);
assert.equal(sent[0].url, '/api/community-work-stats');
assert.equal(sent[0].options.credentials, 'omit');
assert.equal(sent[0].options.referrerPolicy, 'no-referrer');
assert.deepEqual(JSON.parse(sent[0].options.body), [view, copy, view, view]);
allowed = false; open(flagged); flush();
assert.equal(sent.length, 1);
console.log('PASS community work stats');
