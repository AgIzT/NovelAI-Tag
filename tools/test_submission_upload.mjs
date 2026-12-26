// 投稿图片逐张上传、每日篇数：node tools/test_submission_upload.mjs
// 25 张、单张 50 MB 边界、传坏和断点续传、重复提交、残留清理、流式认参数、账号和未登录的每日篇数、第 5 篇提醒。
import assert from 'node:assert/strict';
import { dailyReminder } from '../site/assets/community/compose-send.js';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { makeAccountEnv, signInAs } from './account-test-harness.mjs';
import { onRequestPost as start, onRequestPut as put } from '../functions/api/submit-upload.js';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestPost as owner } from '../functions/api/community-owner.js';
import { NSFW_ZONE_SETTINGS_KEY, writeNsfwZoneSettings } from '../functions/_community-hub.js';
import { readRecord } from '../functions/_store.js';
import { toEntry } from '../functions/_lib.js';
import { digestHex, submissionIdentity } from '../functions/_community-owner.js';
import { extractTextParams } from '../functions/_params_core.js';
import { ParamsScanner, readStreamParams } from '../functions/_params_stream.js';
import { peekDailySubmissions, takeDailySubmission } from '../functions/_submission_guards.js';
import { DAILY_SUBMISSIONS, SUBMISSION_LIMITS } from '../site/assets/community/submission-limits.js';

const ORIGIN = 'https://example.test';
const MB = 1024 * 1024;
const migrations = await readMigrations('0004_submission_guards.sql', '0008_community_submit_rate.sql');
const enc = new TextEncoder();

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(enc.encode(type), 4);
  out.set(data, 8);
  return out;
}
const concat = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
// texts 写在像素数据前，after 写在后面；size 用一整块 IDAT 凑到指定字节数。
function png({ n = 0, texts = {}, after = {}, size = 0, width = 64, height = 48 } = {}) {
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width); new DataView(ihdr.buffer).setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = 6;
  const text = all => Object.entries(all).map(([k, v]) => chunk('tEXt', enc.encode(`${k}\0${v}`)));
  const head = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...text(texts)];
  const tail = [...text(after), chunk('IEND', new Uint8Array(0))];
  const fixed = [...head, ...tail].reduce((sum, p) => sum + p.length, 0) + 12;
  const pixels = new Uint8Array(size ? size - fixed : 8);
  pixels[0] = n & 255; pixels[1] = n >> 8;
  return concat([...head, chunk('IDAT', pixels), ...tail]);
}
const nai = prompt => ({ Software: 'NovelAI', Comment: JSON.stringify({ prompt, uc: 'lowres' }) });
const jpg = n => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, n & 255, n >> 8, 0xff, 0xd9]);

const makeEnv = (extra = {}) => ({ STRINGS_BUCKET: new MemoryR2(), COMMUNITY_DB: storeDb('d1', migrations), RATE_LIMIT_SALT: 'fixture',
  STRINGS_PUBLIC_BASE: 'https://cdn.example.test', ...extra });
const image = async (original, preview, ext = 'png') => ({ original, preview, upload: {
  original: { size: original.length, sha256: await digestHex(original), ext }, preview: { size: preview.length, sha256: await digestHex(preview), ext: 'jpg' } } });

function client(env, { ip = '203.0.113.9', cookie = '' } = {}) {
  const base = { 'cf-connecting-ip': ip, ...(cookie && { cookie, origin: ORIGIN, 'sec-fetch-site': 'same-origin' }) };
  const call = async (handler, url, init) => {
    const response = await handler({ env, request: new Request(ORIGIN + url, { ...init, headers: { ...base, ...init.headers }, ...(init.body instanceof ReadableStream && { duplex: 'half' }) }) });
    return { status: response.status, ...await response.json() };
  };
  return {
    start: (key, images, extra = {}) => call(start, '/api/submit-upload', { method: 'POST',
      headers: { 'Idempotency-Key': key, 'content-type': 'application/json' }, body: JSON.stringify({ images: images.map(one => one.upload), ...extra }) }),
    put: (key, part, body, length = body.length) => call(put, '/api/submit-upload', { method: 'PUT',
      headers: { 'Idempotency-Key': key, 'X-Upload-Part': part, 'content-length': String(length) }, body }),
    submit(key, metas = [], fields = {}) {
      const form = new FormData();
      for (const [k, v] of Object.entries({ requestKey: key, consent: '1', prompt: '1girl, smile', uploaded: '1', imagesMeta: JSON.stringify(metas), ...fields })) form.set(k, v);
      return call(submit, '/api/submit', { method: 'POST', headers: { 'Idempotency-Key': key }, body: form });
    },
    async all(images, { key = crypto.randomUUID(), metas, fields } = {}) {
      const started = await this.start(key, images);
      if (started.status !== 200) return { key, ...started };
      for (const part of started.missing) {
        const [index, kind] = part.split('.');
        assert.equal((await this.put(key, part, images[index][kind])).status, 200);
      }
      return { key, ...await this.submit(key, metas, fields) };
    },
  };
}
const keysUnder = (env, prefix) => [...env.STRINGS_BUCKET.objects.keys()].filter(key => key.startsWith(prefix));
const recordOf = async (env, id) => (await readRecord(env, 'community', id))?.record;
const single = async n => [await image(png({ n }), jpg(n))];

/* ---- 25 张：顺序、参数、尺寸、原图大小都对，传完不留清单 ---- */
{
  const env = makeEnv(), guest = client(env);
  const images = [];
  for (let i = 0; i < SUBMISSION_LIMITS.imageCount; i += 1) images.push(await image(png({ n: i, texts: nai(`prompt ${i}`), width: 100 + i }), jpg(i)));
  const result = await guest.all(images, { fields: { prompt: 'prompt 0' } });
  assert.equal(result.status, 201, JSON.stringify(result));
  const record = await recordOf(env, result.id);
  assert.deepEqual(record.images.map(one => [one.rawTag, one.width, one.origBytes, one.params.verified]), images.map((one, i) => [`prompt ${i}`, 100 + i, one.original.length, true]));
  assert.equal(record.perImagePrompts, true);
  for (const [i, one] of record.images.entries()) {
    assert.equal(one.contentHash, images[i].upload.original.sha256, '查重用的摘要和以前一样取自原图');
    assert.deepEqual(env.STRINGS_BUCKET.objects.get(one.origKey), images[i].original, '原图逐字节保留');
    assert.ok(env.STRINGS_BUCKET.objects.has(one.key));
  }
  assert.equal(toEntry(env, record).images[3].originalBytes, images[3].original.length, '公开数据带原图大小');
  assert.deepEqual(keysUnder(env, 'community/submission-'), [], '清单和识别结果都清掉');
  assert.match((await guest.start(crypto.randomUUID(), [...images, images[0]])).error, /最多 25 张/);
}

/* ---- 单张 50 MB：正好能投，多 1 字节拦下；原图以流写入，不整张读进内存 ---- */
{
  const env = makeEnv(), guest = client(env);
  const big = png({ texts: nai('big one'), size: SUBMISSION_LIMITS.origBytes });
  assert.equal(big.length, 50 * MB);
  const save = env.STRINGS_BUCKET.put.bind(env.STRINGS_BUCKET);
  const streamed = [];
  env.STRINGS_BUCKET.put = (key, value, options) => { if (key.includes('.orig.')) streamed.push(value instanceof ReadableStream); return save(key, value, options); };
  const result = await guest.all([await image(big, jpg(1))]);
  assert.equal(result.status, 201, JSON.stringify(result));
  assert.deepEqual(streamed, [true]);
  const record = await recordOf(env, result.id);
  assert.equal(record.images[0].origBytes, 50 * MB);
  assert.equal(record.images[0].params.source, 'NovelAI');
  const over = await image(png({ size: 50 * MB + 1 }), jpg(2));
  const refused = await guest.start(crypto.randomUUID(), [over]);
  assert.equal(refused.status, 413);
  assert.match(refused.error, /第 1 张图超过 50 MB/);
}

/* ---- 传坏、类型不符、长度不符都不算传好；断了接着传只传缺的 ---- */
{
  const env = makeEnv(), guest = client(env), key = crypto.randomUUID();
  const images = [await image(png({ n: 1 }), jpg(1)), await image(png({ n: 2 }), jpg(2)), await image(jpg(9), jpg(3), 'png')];
  assert.equal((await guest.put(key, '0.original', images[0].original)).code, 'UPLOAD_EXPIRED', '没登记不收');
  const { missing } = await guest.start(key, images);
  assert.deepEqual(missing, ['0.preview', '0.original', '1.preview', '1.original', '2.preview', '2.original']);
  const broken = images[0].original.slice(); broken[broken.length - 20] ^= 1;
  const warn = console.warn; console.warn = () => {};
  assert.equal((await guest.put(key, '0.original', broken)).status, 503, '内容和摘要对不上');
  console.warn = warn;
  assert.equal((await guest.put(key, '0.original', images[0].original.slice(1))).status, 400, '长度不对');
  assert.match((await guest.put(key, '2.original', images[2].original)).error, /第 3 张图不是有效的/);
  assert.equal((await guest.put(crypto.randomUUID(), '0.original', images[0].original)).code, 'UPLOAD_EXPIRED', '别人的标识传不进来');
  for (const part of ['0.preview', '0.original', '1.preview']) assert.equal((await guest.put(key, part, images[part[0]][part.slice(2)])).status, 200);
  assert.equal((await guest.submit(key)).code, 'UPLOAD_INCOMPLETE');
  // 去掉坏的那张、调换顺序再投：已经传好的不用重传。
  const kept = [images[1], images[0]];
  assert.deepEqual((await guest.start(key, kept)).missing, ['0.original']);
  assert.equal((await guest.put(key, '0.original', images[1].original)).status, 200);
  const result = await guest.submit(key);
  assert.equal(result.status, 201);
  const record = await recordOf(env, result.id);
  assert.deepEqual(record.images.map(one => one.contentHash), kept.map(one => one.upload.original.sha256));
  assert.equal(keysUnder(env, 'community/img/').length, 4, '换掉的图一起清掉');
  assert.deepEqual(keysUnder(env, 'community/submission-'), []);

  // 响应丢了再来一次：不重传、不多算一篇。
  assert.equal((await guest.start(key, kept)).submitted, true);
  const again = await guest.submit(key);
  assert.deepEqual([again.status, again.id, again.today], [201, result.id, undefined]);
  assert.equal((await peekDailySubmissions(env, new Request(ORIGIN, { headers: { 'cf-connecting-ip': '203.0.113.9' } }), '')).count, 1);
}

/* ---- 没投成的图 24 小时后清掉；已投成的不动；同一来源不能一直开新的 ---- */
{
  const env = makeEnv(), guest = client(env);
  const done = await guest.all(await single(1));
  const left = crypto.randomUUID(), images = await single(2);
  await guest.start(left, images);
  await guest.put(left, '0.original', images[0].original);
  const { id } = await submissionIdentity(left);
  assert.equal(keysUnder(env, `community/img/${id}/`).length, 1);
  const now = Date.now;
  Date.now = () => now() + 25 * 60 * 60 * 1000;
  try { await guest.start(crypto.randomUUID(), await single(3)); } finally { Date.now = now; }
  assert.deepEqual([...keysUnder(env, `community/img/${id}/`), ...keysUnder(env, `community/submission-uploads/${id}`), ...keysUnder(env, 'community/submission-upload-params/')], []);
  assert.equal(keysUnder(env, `community/img/${done.id}/`).length, 2, '已投成的稿不受影响');

  const late = crypto.randomUUID(), lateImages = await single(4), lateGuest = client(env, { ip: '203.0.113.66' });
  await lateGuest.start(late, lateImages);
  await lateGuest.put(late, '0.original', lateImages[0].original);
  Date.now = () => now() + 25 * 60 * 60 * 1000;
  try {
    assert.deepEqual((await lateGuest.start(late, lateImages)).missing, ['0.preview'], '隔天接着传，已传好的还在');
    await client(env, { ip: '203.0.113.67' }).start(crypto.randomUUID(), await single(5));
    assert.equal((await lateGuest.put(late, '0.preview', lateImages[0].preview)).status, 200, '重新算 24 小时，不会被清掉');
    assert.equal((await lateGuest.submit(late)).status, 201);
  } finally { Date.now = now; }

  const other = client(env, { ip: '203.0.113.77' });
  for (let i = 0; i < DAILY_SUBMISSIONS.guest + 2; i += 1) assert.equal((await other.start(crypto.randomUUID(), await single(10 + i))).status, 200);
  assert.match((await other.start(crypto.randomUUID(), await single(20))).error, /还没传完/);
}

/* ---- 写入失败：图留着能重试，当天篇数还回去 ---- */
{
  const env = makeEnv(), guest = client(env), key = crypto.randomUUID(), images = await single(1);
  await guest.start(key, images);
  for (const part of ['0.preview', '0.original']) await guest.put(key, part, images[0][part.slice(2)]);
  const save = env.STRINGS_BUCKET.put.bind(env.STRINGS_BUCKET);
  env.STRINGS_BUCKET.put = (name, ...rest) => { if (name.startsWith('community/submission-recovery/')) throw new Error('fixture down'); return save(name, ...rest); };
  const error = console.error; console.error = () => {};
  await assert.rejects(guest.submit(key), /fixture down/);
  console.error = error;
  env.STRINGS_BUCKET.put = save;
  assert.deepEqual((await guest.start(key, images)).missing, []);
  assert.deepEqual((await guest.submit(key)).today, { count: 1, limit: 2, remaining: 1 });
}

/* ---- 每日篇数：未登录 2，撤回不还，北京时间 0 点重置，并发不多放 ---- */
{
  const env = makeEnv(), guest = client(env);
  const first = await guest.all(await single(1));
  const withdrawn = await owner({ env, request: new Request(ORIGIN + '/api/community-owner', { method: 'POST', body: JSON.stringify({ id: first.id, action: 'withdraw' }),
    headers: { authorization: 'Bearer ' + first.ownerToken, 'content-type': 'application/json' } }) });
  assert.equal(withdrawn.status, 200);
  assert.deepEqual((await guest.all(await single(2))).today, { count: 2, limit: 2, remaining: 0 }, '撤回的也算');
  const third = await guest.all(await single(3));
  assert.deepEqual([third.status, third.error], [429, '未登录每天最多投 2 篇，登录后每天可以投 8 篇'], '开始上传前就拦下');
  assert.equal((await client(env, { ip: '203.0.113.10' }).all(await single(4))).status, 201, '不同 IP 各算各的');

  const request = new Request(ORIGIN, { headers: { 'cf-connecting-ip': '198.51.100.1' } });
  const at = Date.parse('2026-12-16T23:59:00+08:00');
  const burst = await Promise.all(Array.from({ length: 6 }, () => takeDailySubmission(env, request, '', at)));
  assert.equal(burst.filter(one => one.allowed).length, 2);
  assert.equal(burst.at(-1).retryAfter, 60);
  assert.equal((await takeDailySubmission(env, request, '', at + 60_000)).count, 1, '过了 0 点重新算');
}

// 另一实例关闭分区后，写入不能复用媒体路径上一次读到的「已开启」。
{
  const env = { ...makeAccountEnv(), ...makeEnv() };
  const user = await signInAs(env, 'zone@example.com');
  const author = client(env, { cookie: user.cookie });
  await writeNsfwZoneSettings(env.STRINGS_BUCKET, true);
  await env.STRINGS_BUCKET.put(NSFW_ZONE_SETTINGS_KEY, JSON.stringify({ enabled: false }));
  const key = crypto.randomUUID();
  const denied = await author.all(await single(4), { key, fields: { nsfw: '1' } });
  assert.equal(denied.status, 400, '旧分区意图必须被明确拒绝');
  assert.equal(await readRecord(env, 'community', (await submissionIdentity(key)).id), null);
  await writeNsfwZoneSettings(env.STRINGS_BUCKET, true);
  const accepted = await author.submit(key, [], { nsfw: '1' });
  assert.equal(accepted.status, 201);
  assert.equal((await recordOf(env, accepted.id)).nsfw, true, '分区恢复后可以按原意续传');
}

/* ---- 账号：第 8 篇能投，第 9 篇拦下；旧页面一次传完的方式也算在内 ---- */
{
  const env = { ...makeAccountEnv(), ...makeEnv() };
  const user = await signInAs(env, 'daily@example.com');
  const author = client(env, { cookie: user.cookie });
  const counts = [];
  for (let i = 0; i < 7; i += 1) counts.push((await author.all(await single(i))).today.count);
  assert.deepEqual(counts, [1, 2, 3, 4, 5, 6, 7]);
  const form = new FormData();
  for (const [k, v] of Object.entries({ requestKey: crypto.randomUUID(), consent: '1', prompt: 'old page' })) form.set(k, v);
  form.append('images', new File([jpg(99)], '1.jpg'));
  const old = await submit({ env, request: new Request(ORIGIN + '/api/submit', { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN, 'sec-fetch-site': 'same-origin' } }) });
  assert.deepEqual((await old.json()).today, { count: 8, limit: 8, remaining: 0 });
  const ninth = await author.all(await single(50));
  assert.deepEqual([ninth.status, ninth.error], [429, '今天的 8 篇已经投满，明天 0 点后可以继续投']);
  assert.equal((await author.start(crypto.randomUUID(), await single(51), { expectedUserId: 'someone-else' })).code, 'ACCOUNT_CHANGED');
  assert.equal((await author.start(crypto.randomUUID(), await single(52), { expectedUserId: '' })).code, 'ACCOUNT_CHANGED',
    '预期游客的上传不能借用已登录会话');
}

/* ---- 流式认参数和整张识别结果一致，切成多小的块都一样 ---- */
{
  const tiff = comment => {
    const text = concat([enc.encode('ASCII\0\0\0'), enc.encode(comment)]);
    const out = new Uint8Array(26 + text.length), view = new DataView(out.buffer);
    out.set(enc.encode('II')); view.setUint16(2, 42, true); view.setUint32(4, 8, true); view.setUint16(8, 1, true);
    view.setUint16(10, 0x9286, true); view.setUint16(12, 7, true); view.setUint32(14, text.length, true); view.setUint32(18, 26, true);
    out.set(text, 26);
    return out;
  };
  const webui = tiff('tree, sky\nNegative prompt: blur\nSteps: 28, Sampler: Euler a, CFG scale: 7, Seed: 1, Size: 832x1216');
  const segment = (marker, data) => concat([new Uint8Array([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255]), data]);
  const riff = (name, data) => { const head = new Uint8Array(8); head.set(enc.encode(name)); new DataView(head.buffer).setUint32(4, data.length, true); return concat([head, data, new Uint8Array(data.length % 2)]); };
  const webp = chunks => { const body = concat([enc.encode('WEBP'), ...chunks]); return concat([riff('RIFF', body).slice(0, 8), body]); };
  const samples = {
    nai: png({ texts: nai('a') }), naiAfterPixels: png({ after: nai('after pixels') }),
    comfy: png({ texts: { prompt: JSON.stringify({ 1: { class_type: 'KSampler', inputs: {} } }), workflow: '{"nodes":[]}' } }),
    plain: png(), truncated: png({ texts: nai('a') }).slice(0, 80),
    jpgExif: concat([new Uint8Array([0xff, 0xd8]), segment(0xe0, new Uint8Array(14)), segment(0xe1, concat([enc.encode('Exif\0\0'), webui])), segment(0xda, new Uint8Array(6)), new Uint8Array(500)]),
    webpExif: webp([riff('VP8 ', new Uint8Array(333)), riff('EXIF', webui)]), webpPlain: webp([riff('VP8 ', new Uint8Array(40))]),
  };
  for (const [name, bytes] of Object.entries(samples)) {
    const expected = await extractTextParams(bytes.slice().buffer).catch(() => null);
    for (const step of [1, 7, 64, bytes.length]) {
      const scanner = new ParamsScanner();
      for (let i = 0; i < bytes.length; i += step) scanner.push(bytes.subarray(i, i + step));
      assert.deepEqual((await scanner.result()).params, expected, `${name} 每次 ${step} 字节`);
    }
    assert.deepEqual((await readStreamParams(bytes)).params, expected);
  }
  assert.equal((await readStreamParams(samples.naiAfterPixels)).params.prompt, 'after pixels');
  assert.equal((await readStreamParams(samples.comfy)).params.source, 'ComfyUI');
  assert.equal((await readStreamParams(samples.webpExif)).params.source, 'SD-WEBUI');
  await assert.rejects(readStreamParams(enc.encode('<html>not an image</html>')));
}

/* ---- 投稿页：第 5 篇提醒一次，其余不提醒 ---- */
{
  const reminder = (counts, limit = 8) => dailyReminder(counts.map(count => ({ count, limit, remaining: limit - count })));
  assert.equal(reminder([5]), '今天已经投了 5 篇，谢谢分享！为了防止刷稿，目前每个账号每天最多投 8 篇，撤回的也算在内。今天还可以投 3 篇。');
  assert.match(reminder([4, 5, 6]), /^今天已经投了 6 篇.*还可以投 2 篇。$/, '逐张投稿跨过第 5 篇也提醒');
  assert.match(reminder([5, 6, 7, 8]), /明天 0 点后可以继续投。$/);
  for (const counts of [[], [4], [6], [8]]) assert.equal(reminder(counts), '');
  assert.equal(reminder([1, 2], 2), '', '未登录不提醒');
}

console.log('submission upload, daily quota and reminder: PASS');
