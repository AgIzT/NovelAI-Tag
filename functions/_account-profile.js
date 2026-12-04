import { AVATAR_BYTES, readAvatarImage } from './_account-avatar-image.js';
import {
  effectiveDisplayName, findAvatarPreset, validateAuthorUrl, validateDisplayName,
} from '../site/assets/app/account-profile.js';

const BODY_BYTES = AVATAR_BYTES + 4096;
const WRITE_LEASE_MS = 2 * 60_000;
const avatarKey = (userId, id) => `avatars/${userId}/${id}`;

export function profileEnabled(env) {
  return Boolean(env.USER_AVATARS);
}

function isMissingAuthorUrlColumn(error) {
  return /(?:no such column:\s*(?:p\.)?|has no column named\s+)author_url\b/i.test(String(error?.message || error));
}

export async function profileRow(env, userId) {
  try {
    return await env.USER_DB.prepare('SELECT display_name, avatar_preset, avatar_id, author_url, revision FROM account_profiles WHERE user_id = ?')
      .bind(userId).first();
  } catch (error) {
    if (!isMissingAuthorUrlColumn(error)) throw error;
    const row = await env.USER_DB.prepare('SELECT display_name, avatar_preset, avatar_id, revision FROM account_profiles WHERE user_id = ?')
      .bind(userId).first();
    return row ? { ...row, author_url: '' } : null;
  }
}

export function publicAvatarSrc(uid, avatarId) {
  return `/api/community-avatar/${uid}?v=${avatarId}`;
}

export function publicAuthorFromRow(env, row) {
  const uid = Number(row?.uid);
  if (!Number.isInteger(uid) || uid <= 0) return null;
  const nameCheck = validateDisplayName(row.display_name || '');
  const customName = nameCheck.ok ? nameCheck.value : '';
  const submitter = effectiveDisplayName(customName, uid);
  const urlCheck = validateAuthorUrl(row.author_url || '');
  const authorUrl = urlCheck.ok ? urlCheck.value : '';
  let authorAvatar = null;
  if (profileEnabled(env) && row.avatar_id) {
    authorAvatar = { kind: 'image', src: publicAvatarSrc(uid, row.avatar_id) };
  } else if (row.avatar_preset && findAvatarPreset(row.avatar_preset)) {
    authorAvatar = { kind: 'preset', preset: row.avatar_preset };
  }
  return { authorUid: uid, submitter, authorUrl, authorAvatar };
}

export function userWithProfile(user, row) {
  if (!row) return { ...user, profileRevision: 0 };
  let avatar = null;
  if (row.avatar_id) avatar = { kind: 'image', src: `/api/account/avatar?v=${row.avatar_id}` };
  else if (row.avatar_preset) avatar = { kind: 'preset', preset: row.avatar_preset };
  const urlCheck = validateAuthorUrl(row.author_url || '');
  return {
    ...user,
    displayName: row.display_name,
    avatar,
    authorUrl: urlCheck.ok ? urlCheck.value : '',
    profileRevision: row.revision,
  };
}

export async function readUserProfile(env, user) {
  return profileEnabled(env) ? userWithProfile(user, await profileRow(env, user.id)) : user;
}

// 在解析 multipart 前按实际字节数截断，Content-Length 可以缺省。
export async function readProfileUpdate(request) {
  if (Number(request.headers.get('content-length')) > BODY_BYTES) return { tooLarge: true };
  if (!request.body) return null;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(BODY_BYTES);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > BODY_BYTES) {
        await reader.cancel();
        return { tooLarge: true };
      }
      buffer.set(value, offset);
      offset += value.byteLength;
    }
    const type = request.headers.get('content-type') || '';
    const body = new Response(buffer.subarray(0, offset), { headers: { 'content-type': type } });
    let data, file;
    if (/^multipart\/form-data\s*;/i.test(type)) {
      const form = await body.formData();
      if (form.getAll('profile').length !== 1 || form.getAll('image').length !== 1) return null;
      data = JSON.parse(form.get('profile'));
      file = form.get('image');
    } else if (/^application\/json(?:\s*;|$)/i.test(type)) {
      data = await body.json();
    } else return null;
    if (!data || typeof data.expectedUserId !== 'string' || !Number.isSafeInteger(data.revision)
        || data.revision < 0 || typeof data.displayName !== 'string') return null;
    const name = validateDisplayName(data.displayName);
    if (!name.ok) return { nameError: name.error };
    const hasAuthorUrl = Object.prototype.hasOwnProperty.call(data, 'authorUrl');
    if (hasAuthorUrl && typeof data.authorUrl !== 'string') return null;
    const urlCheck = hasAuthorUrl ? validateAuthorUrl(data.authorUrl) : { ok: true, value: undefined };
    if (!urlCheck.ok) return { urlError: urlCheck.error };
    const { avatar, revision, expectedUserId } = data;
    const update = { displayName: name.value, authorUrl: urlCheck.value, revision, expectedUserId, preset: null, keepAvatar: false };
    if (file !== undefined) {
      if (avatar?.kind !== 'upload' || !(file instanceof Blob)) return { badAvatar: true };
      if (file.size > AVATAR_BYTES) return { tooLarge: true };
      const image = readAvatarImage(new Uint8Array(await file.arrayBuffer()));
      if (!image || file.type !== image.mime) return { badAvatar: true };
      return { ...update, image };
    }
    if (avatar === null) return update;
    if (avatar?.kind === 'keep') return { ...update, keepAvatar: true };
    if (avatar?.kind === 'preset' && findAvatarPreset(avatar.preset)) return { ...update, preset: avatar.preset };
    return { badAvatar: true };
  } catch { return null; }
  finally { reader.releaseLock(); }
}

// 图像只允许条件覆盖预留的空对象。注销删除空对象后，迟到的上传无法重新创建图像。
async function stageAvatar(env, userId, id, image) {
  const db = env.USER_DB;
  const expires = Date.now() + WRITE_LEASE_MS;
  const reserved = await db.prepare(`
    INSERT INTO account_avatar_objects (user_id, avatar_id, pending_until)
    SELECT id, ?, ? FROM users WHERE id = ?
      AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = users.id)
    RETURNING avatar_id
  `).bind(id, expires, userId).first();
  if (!reserved) return false;
  const key = avatarKey(userId, id);
  const placeholder = await env.USER_AVATARS.put(key, '', { onlyIf: { etagDoesNotMatch: '*' } });
  if (!placeholder) throw new Error('头像对象预留失败');
  const stillPending = await db.prepare(`
    SELECT 1 AS ok FROM account_avatar_objects WHERE user_id = ? AND avatar_id = ? AND pending_until > ?
      AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = ?)
  `).bind(userId, id, Date.now(), userId).first();
  if (!stillPending) {
    await env.USER_AVATARS.delete(key);
    return false;
  }
  return Boolean(await env.USER_AVATARS.put(key, image.bytes, {
    onlyIf: { etagMatches: placeholder.etag }, httpMetadata: { contentType: image.mime },
  }));
}

export async function saveProfile(env, session, current, update) {
  const db = env.USER_DB;
  const userId = session.userId;
  const uploadId = update.image ? crypto.randomUUID() : null;
  try {
    if (uploadId && !await stageAvatar(env, userId, uploadId, update.image)) return null;
    const avatarId = uploadId || (update.keepAvatar ? current.avatar_id : null);
    const authorUrl = update.authorUrl !== undefined ? update.authorUrl : (current?.author_url || '');
    const now = Date.now();
    try {
      return await db.prepare(`
        INSERT INTO account_profiles (user_id, display_name, avatar_preset, avatar_id, author_url, revision)
        SELECT u.id, ?, ?, ?, ?, ? + 1 FROM users u WHERE u.id = ?
          AND COALESCE((SELECT revision FROM account_profiles WHERE user_id = u.id), 0) = ?
          AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = u.id)
          AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = u.id AND expires_at > ?)
          AND (? IS NULL OR EXISTS (SELECT 1 FROM account_avatar_objects
            WHERE user_id = u.id AND avatar_id = ? AND pending_until > ?))
        ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name,
          avatar_preset = excluded.avatar_preset, avatar_id = excluded.avatar_id,
          author_url = excluded.author_url, revision = excluded.revision
        RETURNING display_name, avatar_preset, avatar_id, author_url, revision
      `).bind(update.displayName, update.preset, avatarId, authorUrl, update.revision, userId, update.revision,
        session.tokenHash, now, uploadId, uploadId, now).first();
    } catch (error) {
      if (!isMissingAuthorUrlColumn(error) || authorUrl) throw error;
      const saved = await db.prepare(`
        INSERT INTO account_profiles (user_id, display_name, avatar_preset, avatar_id, revision)
        SELECT u.id, ?, ?, ?, ? + 1 FROM users u WHERE u.id = ?
          AND COALESCE((SELECT revision FROM account_profiles WHERE user_id = u.id), 0) = ?
          AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = u.id)
          AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = u.id AND expires_at > ?)
          AND (? IS NULL OR EXISTS (SELECT 1 FROM account_avatar_objects
            WHERE user_id = u.id AND avatar_id = ? AND pending_until > ?))
        ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name,
          avatar_preset = excluded.avatar_preset, avatar_id = excluded.avatar_id, revision = excluded.revision
        RETURNING display_name, avatar_preset, avatar_id, revision
      `).bind(update.displayName, update.preset, avatarId, update.revision, userId, update.revision,
        session.tokenHash, now, uploadId, uploadId, now).first();
      return saved ? { ...saved, author_url: '' } : null;
    }
  } finally {
    if (uploadId) await db.prepare('UPDATE account_avatar_objects SET pending_until = 0 WHERE user_id = ? AND avatar_id = ?')
      .bind(userId, uploadId).run();
  }
}

// 失效键由 D1 跟踪。只有删除已确认的对象才移除登记，失败可下次重试。
export async function pruneAvatars(env, userId, { deleting = false } = {}) {
  const db = env.USER_DB;
  if (!deleting) await db.prepare(`
    UPDATE account_avatar_objects SET pending_until = 0 WHERE user_id = ? AND pending_until > 0 AND pending_until <= ?
  `).bind(userId, Date.now()).run();
  const { results } = await db.prepare(`
    SELECT o.avatar_id FROM account_avatar_objects o WHERE o.user_id = ? AND (? = 1 OR (
      o.pending_until = 0 AND NOT EXISTS (SELECT 1 FROM account_profiles p WHERE p.user_id = o.user_id AND p.avatar_id = o.avatar_id)
    )) LIMIT 64
  `).bind(userId, Number(deleting)).all();
  if (!results.length) return false;
  const ids = results.map(row => row.avatar_id);
  await env.USER_AVATARS.delete(ids.map(id => avatarKey(userId, id)));
  await db.batch(ids.map(id => db.prepare('DELETE FROM account_avatar_objects WHERE user_id = ? AND avatar_id = ?')
    .bind(userId, id)));
  return true;
}

export function currentAvatar(env, userId, id) {
  return env.USER_AVATARS.get(avatarKey(userId, id));
}
