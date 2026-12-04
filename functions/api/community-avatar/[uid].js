import { accountsReady, fail, serverError } from '../../_account.js';
import { currentAvatar, profileEnabled } from '../../_account-profile.js';

const UID_RE = /^[1-9]\d{0,11}$/;
const VERSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const missing = () => fail(404, 'AVATAR_NOT_FOUND', '头像不存在');

// GET /api/community-avatar/:uid?v=<avatar_id> — 公开只读创作者头像。
// 必须同时命中有效 UID 与当前最新头像版本（122 位随机 UUID），换头像、恢复默认或注销后旧版本即 404。
export async function onRequestGet({ env, request, params }) {
  if (!accountsReady(env) || !profileEnabled(env)) return missing();
  const rawUid = String(params?.uid || '');
  const version = new URL(request.url).searchParams.get('v') || '';
  if (!UID_RE.test(rawUid) || !VERSION_RE.test(version)) return missing();
  const uid = Number(rawUid);
  if (!Number.isSafeInteger(uid) || uid <= 0) return missing();
  try {
    const row = await env.USER_DB.prepare(`
      SELECT n.user_id, p.avatar_id
      FROM account_numbers n
      JOIN account_profiles p ON p.user_id = n.user_id
      WHERE n.uid = ? AND p.avatar_id = ?
        AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = n.user_id)
    `).bind(uid, version).first();
    if (!row?.user_id || row.avatar_id !== version) return missing();
    const headers = {
      // 浏览器可保留图像，通过 ETag 复用前仍需验证该版本有效。
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'cross-origin',
      etag: `"${version}"`,
    };
    if (request.headers.get('if-none-match') === headers.etag) return new Response(null, { status: 304, headers });
    const object = await currentAvatar(env, row.user_id, version);
    const mime = object?.httpMetadata?.contentType;
    if (mime !== 'image/webp' && mime !== 'image/jpeg') return missing();
    return new Response(object.body, { headers: { ...headers, 'content-type': mime } });
  } catch (error) {
    return serverError('public community avatar read failed', error);
  }
}
