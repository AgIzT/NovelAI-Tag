// 投稿上限，前后端共用（functions/ 直接引用这个文件）。2026-12-16 维护者定。
// 图片逐张上传（/api/submit-upload），整篇没有总体积上限。constants.js 的 LIMITS 里张数和原图体积是旧页面一次传完时用的。
const MB = 1024 * 1024;

export const SUBMISSION_LIMITS = Object.freeze({
  imageCount: 25,
  previewBytes: 3 * MB,
  origBytes: 50 * MB,
});

// 每天最多投几篇，按北京时间分天，撤回的也算。未登录按 IP 计。remindAt：账号当天投到第几篇时提醒一次。
export const DAILY_SUBMISSIONS = Object.freeze({ account: 5, guest: 2, remindAt: 3 });
