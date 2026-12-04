import assert from 'node:assert/strict';
import { onRequestGet as meGet } from '../functions/api/account/me.js';
import { onRequestGet as avatarGet } from '../functions/api/account/avatar.js';
import { onRequestGet as publicAvatarGet } from '../functions/api/community-avatar/[uid].js';
import { onRequestPost as profilePost } from '../functions/api/account/profile.js';
import { onRequestPost as codePost } from '../functions/api/account/code.js';
import { onRequestPost as deletePost } from '../functions/api/account/delete.js';
import { currentUser, updateAccountProfile } from '../site/assets/app/account-client.js';
import { readLocalProfile, writeLocalProfile } from '../site/assets/app/account-profile.js';
import { callHandler, handlerFetch, makeAccountEnv, ORIGIN, signInAs } from './account-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { readMigrationsFrom, SqliteD1 } from './sqlite-d1-test-harness.mjs';

// 一张实际编码的 256 × 256 静态 WebP。
const WEBP = 'UklGRrYAAABXRUJQVlA4IKoAAADwEACdASoAAQABPkkkkUaioiGhICgAUAkJaW7hdrEbQArN2vFych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2Tj+AA/v+EZ//rXn7kYAf6S6XFoAAAAAAAAAAAAA==';
const image = { kind: 'image', src: 'data:image/webp;base64,' + WEBP };
const bucket = new MemoryR2({ latencyMs: 2 });
const env = makeAccountEnv({ USER_AVATARS: bucket, ACCOUNT_PREVIEW_CATALOG_RETIRED: 'true' });
const routes = [
  { match: path => path === '/api/account/me', handler: meGet },
  { match: path => path === '/api/account/profile', handler: profilePost },
];
const first = await signInAs(env, 'profile@example.com');
const second = await signInAs(env, 'profile@example.com');
const intruder = await signInAs(env, 'other@example.com');
function device(account) {
  const map = new Map();
  const storage = { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) };
  return { storage, fetch: handlerFetch(env, routes, () => account.cookie), expectedUserId: account.userId };
}
const desktop = device(first);
const phone = device(second);
const write = (opts, user, displayName, avatar, authorUrl) => updateAccountProfile(
  { displayName, avatar, ...(authorUrl !== undefined ? { authorUrl } : {}) },
  { ...opts, user },
);
const getImage = (src, cookie, etag) => avatarGet({ env, request: new Request(ORIGIN + src, {
  headers: { ...(cookie && { cookie }), ...(etag && { 'if-none-match': etag }) },
}) });
const getPublicImage = (uid, version, etag) => publicAvatarGet({
  env,
  params: { uid: String(uid) },
  request: new Request(`${ORIGIN}/api/community-avatar/${uid}?v=${version}`, {
    headers: { ...(etag && { 'if-none-match': etag }) },
  }),
});

{
  const migration = await readMigrationsFrom('migrations-users', '0001_accounts.sql', '0002_favorites_sync.sql',
    '0003_account_numbers.sql', '0004_sync_read_costs.sql', '0005_account_deletions.sql', '0006_account_profiles.sql');
  const legacy = makeAccountEnv({ USER_DB: new SqliteD1(migration), USER_AVATARS: new MemoryR2() });
  const account = await signInAs(legacy, 'profile-schema-0006@example.com');
  const save = (revision, fields) => callHandler(profilePost, legacy, '/api/account/profile', {
    cookie: account.cookie,
    body: { expectedUserId: account.userId, revision, displayName: '旧库资料', avatar: null, ...fields },
  });
  const unsetUrl = await save(0, { avatar: { kind: 'preset', preset: 'sage' } });
  assert.equal(unsetUrl.status, 200, '0006 仍可更新头像和昵称');
  assert.deepEqual(unsetUrl.body.user.avatar, { kind: 'preset', preset: 'sage' });
  const emptyUrl = await save(1, { authorUrl: '' });
  assert.equal(emptyUrl.status, 200, '0006 仍可保存显式空主页');
  assert.equal(emptyUrl.body.user.authorUrl, '');
  const authorUrl = 'https://creator.example/legacy';
  assert.equal((await save(2, { authorUrl })).status, 503, '非空主页需要先执行 0007');
  legacy.USER_DB.sqlite.exec(await readMigrationsFrom('migrations-users', '0007_account_profile_url.sql'));
  const updated = await save(2, { authorUrl });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.user.authorUrl, authorUrl);
}

for (const [fields, code] of [
  [{ displayName: '用户 #10\u200B42' }, 'BAD_NAME'],
  [{ authorUrl: 'https://creator.example/' + '画'.repeat(56) }, 'BAD_AUTHOR_URL'],
]) {
  const invalid = await callHandler(profilePost, env, '/api/account/profile', {
    cookie: first.cookie,
    body: { expectedUserId: first.userId, revision: 0, displayName: '校验示例', avatar: null, ...fields },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, code);
}

writeLocalProfile(first.userId, { displayName: '本机资料', avatar: image }, desktop.storage);
const local = await currentUser(desktop);
const blank = await currentUser(phone);
assert.equal(local.profileRevision, 0);
assert.equal(local.profileSource, 'local');
assert.equal(blank.displayName, '');
await assert.rejects(write(desktop, local, '用户 #1', null), { code: 'BAD_NAME' });
await assert.rejects(write(desktop, local, 'Invalid', { kind: 'image', src: 'data:image/webp;base64,QUJD' }), { code: 'BAD_AVATAR' });
await assert.rejects(write(desktop, local, 'External URL', { kind: 'image', src: 'https://example.com/remote.webp' }), { code: 'BAD_AVATAR' });
await assert.rejects(write(desktop, local, 'Bad URL', null, 'javascript:alert(1)'), { code: 'BAD_AUTHOR_URL' });
const imported = (await write(desktop, local, local.displayName, local.avatar, 'https://creator.example/me')).user;
assert.equal(imported.profileRevision, 1);
assert.equal(imported.authorUrl, 'https://creator.example/me');
assert.equal(readLocalProfile(first.userId, desktop.storage), null);
assert.equal(bucket.objects.size, 1);
const onPhone = await currentUser(phone);
assert.equal(onPhone.displayName, '本机资料');
assert.equal(onPhone.authorUrl, 'https://creator.example/me');
assert.deepEqual(onPhone.avatar, imported.avatar);
const avatarVersion = new URL(ORIGIN + onPhone.avatar.src).searchParams.get('v');
let publicResp = await getPublicImage(onPhone.uid, avatarVersion);
assert.equal(publicResp.status, 200, '公开头像无需登录会话');
assert.equal(publicResp.headers.get('content-type'), 'image/webp');
assert.equal(publicResp.headers.get('cross-origin-resource-policy'), 'cross-origin');
assert.equal(publicResp.headers.get('cache-control'), 'private, no-cache', '缓存重用前必须验证当前版本');
assert.deepEqual(Buffer.from(await publicResp.arrayBuffer()), Buffer.from(WEBP, 'base64'));
const publicEtag = publicResp.headers.get('etag');
const unchanged = await getPublicImage(onPhone.uid, avatarVersion, publicEtag);
assert.equal(unchanged.status, 304);
assert.equal(unchanged.headers.get('cache-control'), 'private, no-cache');
assert.equal((await getPublicImage(onPhone.uid + 99, avatarVersion)).status, 404, '错配 UID 不可读他人头像');
assert.equal((await getPublicImage(onPhone.uid, '00000000-0000-4000-8000-000000000000')).status, 404);
let response = await getImage(onPhone.avatar.src, second.cookie);
assert.equal(response.status, 200);
assert.equal(response.headers.get('content-type'), 'image/webp');
assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(WEBP, 'base64'));
const etag = response.headers.get('etag');
assert.equal((await getImage(onPhone.avatar.src, second.cookie, etag)).status, 304);
assert.equal((await getImage(onPhone.avatar.src, intruder.cookie, etag)).status, 404);
assert.equal((await getImage(onPhone.avatar.src)).status, 401);
await assert.rejects(write(phone, blank, '旧页面', null), { code: 'PROFILE_CHANGED' });
const renamed = (await write(phone, onPhone, '只改名称', onPhone.avatar)).user;
assert.equal(renamed.avatar.src, onPhone.avatar.src);
assert.equal(renamed.authorUrl, 'https://creator.example/me', '未传 authorUrl 时保留原主页链接');
assert.equal(renamed.profileRevision, 2);
const contenders = await Promise.allSettled([write(desktop, renamed, '电脑', image), write(phone, renamed, '手机', image)]);
assert.equal(contenders.filter(result => result.status === 'fulfilled').length, 1);
assert.equal(contenders.find(result => result.status === 'rejected').reason.code, 'PROFILE_CHANGED');
assert.equal(bucket.objects.size, 1, '清理被替换和竞争失败的图片');
assert.equal((await getImage(onPhone.avatar.src, first.cookie)).status, 404);
assert.equal((await getPublicImage(onPhone.uid, avatarVersion, publicEtag)).status, 404, '更换头像后旧公开版本立即 404');
const winner = await currentUser(desktop);
const winnerVersion = new URL(ORIGIN + winner.avatar.src).searchParams.get('v');
const winnerEtag = (await getPublicImage(winner.uid, winnerVersion)).headers.get('etag');
writeLocalProfile(first.userId, { displayName: '旧设备残留' }, phone.storage);
const reset = (await write(desktop, winner, '', null, '')).user;
assert.equal(bucket.objects.size, 0);
assert.equal((await getPublicImage(winner.uid, winnerVersion, winnerEtag)).status, 404, '恢复默认后旧公开版本立即 404');
assert.equal(reset.authorUrl, '');
assert.equal(reset.profileRevision, 4);
assert.equal((await currentUser(phone)).displayName, '', '恢复默认后旧本机资料不能复活');
const beforeDeletion = (await write(desktop, reset, '注销前头像', image)).user;
const beforeDelVersion = new URL(ORIGIN + beforeDeletion.avatar.src).searchParams.get('v');
const beforeDelAvatar = await getPublicImage(beforeDeletion.uid, beforeDelVersion);
assert.equal(beforeDelAvatar.status, 200);
const originalPut = bucket.put.bind(bucket);
let putStarted, continuePut;
const writing = new Promise(resolve => { putStarted = resolve; });
const proceed = new Promise(resolve => { continuePut = resolve; });
bucket.put = async (key, value, options) => {
  if (options?.onlyIf?.etagMatches) { putStarted(); await proceed; }
  return originalPut(key, value, options);
};
const lateUpload = assert.rejects(write(desktop, beforeDeletion, '注销时仍在上传', image), { code: 'SIGNED_OUT' });
await writing;

const email = 'profile@example.com';
const code = await callHandler(codePost, env, '/api/account/code', { cookie: first.cookie, body: { email, purpose: 'delete' } });
assert.equal(code.status, 200);
const otp = /验证码：(\d{6})/.exec(env.ACCOUNT_MAILER.sent.at(-1).text)[1];
const deleted = await callHandler(deletePost, env, '/api/account/delete', { cookie: first.cookie, body: { email, code: otp } });
continuePut();
assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
await lateUpload;
assert.equal(bucket.objects.size, 0);
assert.equal((await getPublicImage(beforeDeletion.uid, beforeDelVersion, beforeDelAvatar.headers.get('etag'))).status, 404,
  '注销后旧 ETag 不能复用公开头像');
assert.equal(env.USER_DB.rows('SELECT * FROM account_profiles').length, 0);
assert.equal(env.USER_DB.rows('SELECT * FROM account_avatar_objects').length, 0);
assert.equal(await currentUser(phone), null);
console.log('PASS account profiles: binary upload, cross-device migration, access control, concurrent updates, reset and account deletion');
