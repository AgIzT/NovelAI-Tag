import { accountDeletionMode, accountsReady, fail, readSession, serverError, signedOut } from '../../_account.js';
import { currentAvatar, profileEnabled, profileRow } from '../../_account-profile.js';

const missing = () => fail(404, 'AVATAR_NOT_FOUND', '头像不存在');

export async function onRequestGet({ env, request }) {
  if (!accountsReady(env) || !profileEnabled(env)) return missing();
  const version = new URL(request.url).searchParams.get('v');
  if (!version || !/^[0-9a-f-]{36}$/.test(version)) return missing();
  try {
    const session = await readSession(env, request);
    if (!session) return signedOut();
    const profile = await profileRow(env, session.userId);
    if (profile?.avatar_id !== version || await accountDeletionMode(env, session.userId)) return missing();
    const headers = { 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff', etag: `"${version}"` };
    if (request.headers.get('if-none-match') === headers.etag) return new Response(null, { status: 304, headers });
    const object = await currentAvatar(env, session.userId, version);
    const mime = object?.httpMetadata?.contentType;
    if (mime !== 'image/webp' && mime !== 'image/jpeg') return missing();
    return new Response(object.body, { headers: { ...headers, 'content-type': mime } });
  } catch (error) {
    return serverError('account avatar read failed', error);
  }
}
