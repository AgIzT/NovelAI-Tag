import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MemoryR2 } from '../../memory-r2-test-harness.mjs';
import { submissionBody } from '../../../site/assets/community/compose-core.js';

const [bridgePath, originalPath, historicalPath] = process.argv.slice(2);
if (!historicalPath) throw new Error('Usage: node verify.mjs <bridge release> <original release> <previous hub release>');
const root = fileURLToPath(new URL('../../../', import.meta.url));
async function release(dir, hasOwner = false) {
  const load = path => import(pathToFileURL(resolve(dir, 'functions', path)).href);
  return {
    page: await readFile(resolve(dir, 'site/review.html')),
    submit: (await load('api/submit.js')).onRequestPost,
    admin: await load('api/admin/community/[[path]].js'),
    community: (await load('api/community.js')).onRequestGet,
    owner: hasOwner && (await load('api/community-owner.js')).onRequestPost,
  };
}
const current = await release(root, true);
const bridge = await release(bridgePath);
const original = await release(originalPath);
const historical = await release(historicalPath, true);
assert.deepEqual(bridge.page, original.page);
assert.notDeepEqual(current.page, original.page);
let active = current;
const bucket = new MemoryR2();
const env = { STRINGS_BUCKET: bucket, STRINGS_PUBLIC_BASE: '/r2', ADMIN_TOKEN: 'local-fixture' };
const aggregate = 'community/community.json';
const snapshots = id => 'community/records/' + id + '.json';
const canonical = async id => (await bucket.get(snapshots(id))).json();
const server = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, origin);
    const request = new Request(url, { method: incoming.method, headers: incoming.headers,
      ...(incoming.method === 'POST' ? { body: incoming, duplex: 'half' } : {}) });
    const context = { env, request };
    let response;
    if (url.pathname === '/review.html') response = new Response(active.page);
    else if (url.pathname === '/api/submit') response = await active.submit(context);
    else if (url.pathname === '/api/community') response = await active.community(context);
    else if (url.pathname === '/api/community-owner' && active.owner) response = await active.owner(context);
    else if (/^\/api\/admin\/community(?:\/|$)/.test(url.pathname)) {
      const path = url.pathname.split('/').slice(4);
      const method = incoming.method === 'POST' ? 'onRequestPost' : 'onRequestGet';
      response = await active.admin[method]({ ...context, params: { path } });
    } else response = new Response(null, { status: 404 });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    outgoing.writeHead(500, { 'content-type': 'application/json' });
    outgoing.end(JSON.stringify({ error: String(error) }));
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const post = (path, body, token) => fetch(origin + path, { method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
  body: JSON.stringify(body) });
const act = (op, body) => post('/api/admin/community/' + op, body, env.ADMIN_TOKEN);
const owner = (receipt, action, extra) => post('/api/community-owner', { id: receipt.id, action, ...extra }, receipt.ownerToken);
const browse = async (query = '') => (await fetch(origin + '/api/community' + query)).json();
const returns = '?view=returns&codexId=atlas&entryId=artist';
const listIds = async query => (await browse(query)).entries.map(entry => entry.id).sort();
async function json(response, expected = 200) {
  const reply = await response;
  const value = await reply.json();
  assert.equal(reply.status, expected, JSON.stringify(value));
  return value;
}
function draft() {
  const requestKey = crypto.randomUUID();
  const group = ['first', 'second'].map((name, n) => {
    const file = new File([Uint8Array.of(255, 216, 255, 224, n, 0, 255, 217)], name + '.jpg', { type: 'image/jpeg' });
    return { file, blob: file, prompt: name + ' positive', negative: n ? '' : 'first negative',
      model: name + ' model', characterPrompts: n ? [] : [{ label: 'char1', prompt: 'pose', negative: 'shade' }],
      detected: { source: 'NAI', via: 'stealth' }, width: 700, height: 900 };
  });
  const form = submissionBody(group, { requestKey, title: 'Release drill', comment: 'Original', submitter: 'Tester',
    refEntry: { codexId: 'atlas', entryId: 'artist', title: 'internal source title' },
    authorUrl: 'https://example.test/creator', consent: true, allowCodex: true });
  return { form, requestKey };
}
async function publish() {
  const { form, requestKey } = draft();
  const receipt = await json(fetch(origin + '/api/submit', { method: 'POST', body: form,
    headers: { 'Idempotency-Key': requestKey } }), 201);
  // Only the current handler requires proof of the reviewed version. Leave every historical request intact.
  const list = await json(fetch(origin + '/api/admin/community?status=pending', { headers: { authorization: 'Bearer ' + env.ADMIN_TOKEN } }));
  const expectedReviewVersion = list.items.find(item => item.id === receipt.id)?.reviewVersion;
  assert.ok(expectedReviewVersion);
  await json(act('approve', { id: receipt.id, expectedReviewVersion, edits: { featured: true, nominate: true, coverIndex: 1 } }));
  assert.equal((await canonical(receipt.id)).version, 3);
  return receipt;
}
const put = bucket.put.bind(bucket);
function failNextAggregateWrite() {
  bucket.put = (key, ...args) => {
    if (key === aggregate) {
      bucket.put = put;
      throw new Error('Injected aggregate write failure');
    }
    return put(key, ...args);
  };
}
const privateFields = /ownerDigest|ownerToken|contentHash|consentAt|codexConsent|adminNote|nominate|wasPublished|internal source title|privateExtension/;

async function verifyUndatedAuthorHistory(evidence, op) {
  active = historical;
  const old = new MemoryR2();
  env.STRINGS_BUCKET = old;
  const { form } = draft();
  const receipt = await json(fetch(origin + '/api/submit', { method: 'POST', body: form }), 201);
  const snapshot = async id => (await old.get(snapshots(id))).json();
  const draftRecord = (await snapshot(receipt.id)).record;
  const id = crypto.randomUUID();
  const key = 'community/approved/' + id + '.json';
  await old.put(key, JSON.stringify({ ...draftRecord, id }));
  await json(act('approve', { id: receipt.id }));
  if (evidence === 'cleanup') await json(act('update', { id, status: 'approved', edits: { comment: 'v2 canonical' } }));
  assert.ok((await listIds()).includes(id));
  assert.equal((await json(owner({ ...receipt, id }, 'edit', { comment: 'Historical re-review' }))).status, 'pending');
  const pending = await snapshot(id);
  assert.equal(pending.version, 2);
  assert.ok(!pending.record.wasPublished && !pending.record.firstPublishedAt && !pending.record.publishedAt);
  assert.ok((await listIds()).includes(id), 'old hub leaves its undated re-review in the public snapshot');
  if (evidence !== 'directory') await old.delete(key);
  if (evidence !== 'snapshot') await json(act('update', { id: receipt.id, status: 'approved', edits: {} }));
  assert.equal((await listIds()).includes(id), evidence === 'snapshot');
  assert.equal(Boolean(pending.indexCleanupKeys?.some(k => k.includes('/approved/'))), evidence === 'cleanup');
  active = bridge;
  if (evidence === 'snapshot') {
    const put = old.put.bind(old);
    old.put = (k, ...args) => {
      if (k === aggregate) {
        old.put = put;
        throw new Error('Failure after the evidence has been persisted');
      }
      return put(k, ...args);
    };
    await json(act(op, { id, status: 'pending' }), 503);
    assert.equal((await snapshot(id)).record.wasPublished, true);
  }
  if (op === 'unpublish') await json(act(op, { id }), 409);
  else await json(act(op, { id, status: 'pending' }));
  const migrated = await snapshot(id);
  assert.equal(migrated.version, 3);
  assert.equal(migrated.record.wasPublished, true);
  assert.ok(!(await listIds()).includes(id));
  await json(act('publish', { id, status: migrated.status }));
  assert.equal((await snapshot(id)).record.firstPublishedAt, 0);
  active = current;
  assert.equal((await browse('?view=activity')).dayCount, 1, 'only the genuine first approval is new');
  if (evidence === 'snapshot') {
    active = historical;
    const fresh = await json(fetch(origin + '/api/submit', { method: 'POST', body: draft().form }), 201);
    active = bridge;
    const untouched = await snapshot(fresh.id);
    await json(act('approve', { id: fresh.id }));
    const approved = await snapshot(fresh.id);
    assert.equal(approved.revision, untouched.revision + 1, 'no migration CAS for a genuine first approval');
    assert.ok(!approved.record.wasPublished && approved.record.firstPublishedAt > 0);
  }
  env.STRINGS_BUCKET = bucket;
  active = current;
}

try {
  await verifyUndatedAuthorHistory('snapshot', 'reject');
  await verifyUndatedAuthorHistory('directory', 'delete');
  await verifyUndatedAuthorHistory('cleanup', 'unpublish');
  console.log('PASS original hub creates undated v2 re-reviews; isolated snapshot, directory and cleanup evidence each recover');

  const kept = await publish();
  const removed = await publish();
  assert.equal((await json(owner(removed, 'withdraw'))).status, 'withdrawn');
  const before = await canonical(kept.id);
  assert.ok(before.record.perImagePrompts);
  assert.equal(before.record.images.length, 2);
  for (const im of before.record.images) assert.match(im.contentHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(await listIds(), [kept.id]);

  active = original;
  const untouched = async (op, body) => {
    const snapshot = await (await bucket.get(snapshots(body.id))).text();
    await json(act(op, body), 503);
    assert.equal(await (await bucket.get(snapshots(body.id))).text(), snapshot);
  };
  await untouched('update', { id: kept.id, status: 'approved', edits: { comment: 'must not save' } });
  await untouched('publish', { id: removed.id, status: 'deleted' });
  await untouched('restore', { id: removed.id, targetStatus: 'approved' });
  console.log('PASS unpatched main rejects all three v3 writes; canonical bytes are identical');

  active = bridge;
  const shown = await fetch(origin + '/review.html');
  assert.deepEqual(Buffer.from(await shown.arrayBuffer()), original.page);
  const initial = await browse();
  assert.ok(!('returnIndex' in initial) && !('returnGroups' in initial));
  await json(act('publish', { id: removed.id, status: 'deleted' }), 409);
  await json(act('restore', { id: removed.id, targetStatus: 'approved' }), 409);
  const batch = await json(act('batch', { action: 'restore', ids: [removed.id], targetStatus: 'hidden' }));
  assert.equal(batch.changed, 0);
  assert.equal(batch.failed[0].status, 409);
  assert.equal((await canonical(removed.id)).status, 'deleted');
  // Simulate a future image field in storage; it must survive the bridge privately.
  const recordHead = await bucket.head(snapshots(kept.id));
  before.record.images[1].privateExtension = { version: 7, marker: 'fixture' };
  before.record.images[0].rawTag = 'independent first positive';
  before.record.images[0].negative = 'independent first negative';
  await bucket.put(snapshots(kept.id), JSON.stringify(before), { customMetadata: recordHead.customMetadata });
  const edited = await json(act('update', { id: kept.id, status: 'approved',
    edits: { prompt: before.record.prompt, negative: before.record.negative, coverIndex: 1, comment: 'Bridge edit' } }));
  assert.ok(!('ownerDigest' in edited.item));
  assert.doesNotMatch(JSON.stringify(edited.item.images), /contentHash|privateExtension/);
  const after = await canonical(kept.id);
  assert.equal(after.version, 3);
  assert.deepEqual(after.record.images, before.record.images);
  for (const key of ['ownerDigest', 'codexConsentAt', 'codexConsentVersion', 'consentAt', 'refEntry',
    'featuredAt', 'firstPublishedAt', 'nominate', 'characterPrompts', 'perImagePrompts']) {
    assert.deepEqual(after.record[key], before.record[key], key);
  }
  const view = (await browse()).entries[0];
  assert.equal(view.comment, 'Bridge edit');
  assert.equal(view.coverIndex, 1);
  assert.equal(view.featured, true);
  assert.deepEqual(view.refEntry, { codexId: 'atlas', entryId: 'artist' });
  assert.equal(view.images[1].rawTag, 'second positive');
  assert.equal(view.images[1].negative, '');
  assert.deepEqual(view.images[1].characterPrompts, []);
  assert.equal(view.images[1].model, 'second model');
  assert.doesNotMatch(JSON.stringify(view), privateFields);
  await json(act('update', { id: kept.id, status: 'approved',
    edits: { editFirstImagePrompts: true, prompt: before.record.prompt } }));
  const explicit = (await canonical(kept.id)).record.images[0];
  assert.equal(explicit.rawTag, before.record.prompt, 'explicit edit can deliberately match the stored top-level value');
  assert.equal(explicit.negative, 'independent first negative');
  const changed = await json(act('update', { id: kept.id, status: 'approved', edits: { prompt: 'Bridge positive' } }));
  assert.equal(changed.item.prompt, 'Bridge positive');
  assert.equal((await canonical(kept.id)).record.images[0].rawTag, 'Bridge positive');
  assert.deepEqual((await canonical(kept.id)).record.images[1], before.record.images[1]);
  console.log('PASS old review and batch cannot restore withdrawn; bridge edits, private fields and per-image projection survive');

  const modern = draft();
  const count = (await bucket.list({ prefix: 'community/records/' })).objects.length;
  await json(fetch(origin + '/api/submit', { method: 'POST', body: modern.form,
    headers: { 'Idempotency-Key': modern.requestKey } }), 503);
  assert.equal((await bucket.list({ prefix: 'community/records/' })).objects.length, count);
  const legacy = new FormData();
  legacy.set('prompt', 'Legacy form');
  legacy.append('images', new File([Uint8Array.of(255, 216, 255, 224, 0, 0, 255, 217)], '1.jpg', { type: 'image/jpeg' }));
  const legacyReceipt = await json(fetch(origin + '/api/submit', { method: 'POST', body: legacy }), 201);
  assert.equal((await canonical(legacyReceipt.id)).version, 2);
  await json(act('approve', { id: legacyReceipt.id }));
  assert.equal((await canonical(legacyReceipt.id)).version, 2);

  active = current;
  assert.equal((await json(owner(removed, 'status'))).status, 'withdrawn');
  assert.equal((await json(owner(kept, 'status'))).status, 'approved');
  assert.deepEqual(await listIds(returns), [kept.id]);
  assert.equal((await browse('?view=activity')).dayCount, 2);
  const nomination = await json(fetch(origin + '/api/admin/community/nominations',
    { headers: { authorization: 'Bearer ' + env.ADMIN_TOKEN } }));
  assert.equal(nomination.items[0].id, kept.id);
  await json(act('update', { id: kept.id, status: 'approved', edits: { comment: 'New edit' } }));
  assert.equal((await canonical(kept.id)).record.images[1].contentHash, before.record.images[1].contentHash);
  assert.equal((await browse()).entries.find(entry => entry.id === kept.id).images[1].rawTag, 'second positive');
  assert.deepEqual(await listIds(returns), [kept.id]);
  console.log('PASS bridge accepts old submissions as v2; cached new form stays retryable; new reads, rebuild and nomination pass');

  for (const op of ['reject', 'delete']) {
    const item = await publish();
    failNextAggregateWrite();
    await json(owner(item, 'edit', { comment: 'Re-review' }), 503);
    assert.equal((await canonical(item.id)).record.wasPublished, true);
    assert.ok((await listIds()).includes(item.id));
    active = bridge;
    failNextAggregateWrite();
    await json(act(op, { id: item.id, status: 'pending' }), 503);
    const result = await json(act(op, { id: item.id, status: 'pending' }));
    assert.ok(!('wasPublished' in result.item));
    assert.ok(!(await listIds()).includes(item.id));
    active = current;
    assert.ok(!(await listIds(returns)).includes(item.id));
    assert.equal((await json(owner(item, 'status'))).status, op === 'reject' ? 'rejected' : 'deleted');
  }
  console.log('PASS new re-review with a failed projection, bridge rejection/deletion and retry repair both public views');

  const conflict = await publish();
  const key = snapshots(conflict.id);
  const stored = await canonical(conflict.id);
  const meta = (await bucket.head(key)).customMetadata;
  stored.record.withdrawnAt = Date.now();
  await bucket.put(key, JSON.stringify(stored), { customMetadata: meta });
  active = bridge;
  await json(act('update', { id: kept.id, edits: { comment: 'Rebuild around old conflict' } }));
  assert.ok(!(await listIds()).includes(conflict.id));
  await json(act('update', { id: conflict.id, status: 'approved', edits: { comment: 'Cannot republish' } }), 409);
  active = current;
  assert.ok(!(await listIds(returns)).includes(conflict.id));
  assert.equal((await json(owner(conflict, 'status'))).status, 'withdrawn');
  console.log('PASS historical approved record carrying withdrawnAt stays out of both public projections');

  active = bridge;
  const legacyId = crypto.randomUUID();
  await bucket.put('community/approved/' + legacyId + '.json', JSON.stringify({ id: legacyId, prompt: 'Old prompt',
    negative: 'Old negative', images: [{ file: 'legacy.jpg', negative: 'Old negative' }] }));
  const hidden = await json(act('unpublish', { id: legacyId }));
  assert.equal((await canonical(legacyId)).record.wasPublished, true);
  assert.ok(!('wasPublished' in hidden.item));
  await json(act('update', { id: legacyId, status: 'hidden', edits: { negative: 'Changed negative' } }));
  assert.equal((await canonical(legacyId)).record.images[0].negative, 'Changed negative');
  console.log('PASS undated legacy approval and legacy negative-only image survive transitions and edits');
} finally {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}
