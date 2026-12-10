import { json } from '../../_lib.js';
import { invalidateCommunityPublicCache } from '../../_community-hub.js';
import {
  ACCOUNT_RATE_RULES, accountDeleting, accountDeletionMode, accountsReady, consumeAccountRate, crossOrigin,
  fail, isSameOriginWrite, rateLimited, readSession, serverError, signedOut,
} from '../../_account.js';
import { profileEnabled, profileRow, pruneAvatars, readProfileUpdate, saveProfile, userWithProfile } from '../../_account-profile.js';

const profileChanged = () => fail(409, 'PROFILE_CHANGED', '资料已更新，重新打开编辑窗口后再保存');

export async function onRequestPost(context) {
  const { env, request } = context;
  if (!accountsReady(env) || !profileEnabled(env)) return fail(503, 'PROFILE_UNAVAILABLE', '资料同步暂不可用');
  if (!isSameOriginWrite(request)) return crossOrigin();
  try {
    const session = await readSession(env, request);
    if (!session) return signedOut();
    const userId = session.userId;
    const update = await readProfileUpdate(request);
    if (!update) return fail(400, 'BAD_REQUEST', '资料格式无效');
    if (update.tooLarge) return fail(413, 'PAYLOAD_TOO_LARGE', '保存的头像不能超过 72 KiB');
    if (update.nameError) return fail(400, 'BAD_NAME', update.nameError);
    if (update.urlError) return fail(400, 'BAD_AUTHOR_URL', update.urlError);
    if (update.badAvatar) return fail(400, 'BAD_AVATAR', '请选择 256 × 256 的静态 WebP 或 JPEG 头像');
    if (update.expectedUserId !== userId) return fail(409, 'ACCOUNT_CHANGED', '登录账号已更换');
    if (await accountDeletionMode(env, userId)) return accountDeleting();
    const current = await profileRow(env, userId);
    if ((current?.revision ?? 0) !== update.revision) return profileChanged();
    if (update.keepAvatar && !current?.avatar_id) return fail(400, 'BAD_AVATAR', '当前账号没有已上传的头像');
    const rate = await consumeAccountRate(env, [{ rule: ACCOUNT_RATE_RULES.profileUser, identifier: userId }]);
    if (!rate.allowed) return rateLimited(rate.retryAfter);
    try {
      const saved = await saveProfile(env, session, current, update);
      if (!saved) {
        if (await accountDeletionMode(env, userId)) return accountDeleting();
        return await readSession(env, request) ? profileChanged() : signedOut();
      }
      await invalidateCommunityPublicCache(env);
      return json({ ok: true, user: userWithProfile(session.user, saved) });
    } finally {
      try { await pruneAvatars(env, userId); }
      catch (error) { serverError('account avatar cleanup failed', error); }
    }
  } catch (error) {
    return serverError('account profile update failed', error);
  }
}
