import { err, json, requireAdmin } from '../../_lib.js';
import { onRequestGet as dashboard } from './v2/[[path]].js';
import { isAdminDeviceRequest, issueAdminDevice, revokeAdminDevice } from '../../_admin-device.js';

// 恢复登录与读取首页合为一次请求。匿名加载只返回未登录标记，任何数据都走 v2 同一权限检查。
export async function onRequestGet(context) {
  if (!isAdminDeviceRequest(context.request)) return err('请从本站管理后台操作', 403);
  const response = await dashboard({ ...context, params: { path:['overview'] } });
  return response.status === 401 ? json({ok:true, signedIn:false}) : response;
}

export async function onRequestPost(context) {
  const { request } = context;
  if (!isAdminDeviceRequest(request)) return err('请从本站管理后台操作', 403);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return err('请求格式错误', 415);
  let body;
  try { body = await request.json(); } catch { return err('请求格式错误'); }
  try {
    if (body?.action === 'logout') {
      const cookie = await revokeAdminDevice(context);
      return json({ ok:true }, 200, { 'set-cookie':cookie });
    }
    if (body?.action !== 'login' || typeof body.remember !== 'boolean') return err('登录选项无效');
    // 发新凭据必须重新验证原口令，不能用已有会话自行续期。
    if (!request.headers.get('authorization')) return err('请填写管理口令', 401);
    const denied = await requireAdmin(context);
    if (denied) return denied;
    const { cookie, expiresAt } = await issueAdminDevice(context, body.remember);
    return json({ ok:true, remembered:body.remember, expiresAt }, 200, { 'set-cookie':cookie });
  } catch {
    return err(body.action === 'logout' ? '退出尚未确认，请重试' : '暂时无法创建后台登录，请稍后重试', 503);
  }
}
