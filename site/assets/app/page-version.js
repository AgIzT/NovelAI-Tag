import { toast } from './feedback.js';

/* 网页版本号由 admin-ui/build-site.mjs 写进首页。本地预览读原始模块，没有版本号。 */
export const pageVersion = () => document.querySelector('meta[name="site-version"]')?.content || '';

const MODULE_ERROR = /dynamically imported module|importing a module script/i;

async function pageOutdated() {
  const current = pageVersion();
  if (!current) return false;
  const response = await fetch(new URL('./', document.baseURI), { cache: 'no-store', signal: AbortSignal.timeout(4000) });
  const latest = response.ok && /<meta name="site-version" content="([^"]+)">/.exec(await response.text())?.[1];
  return Boolean(latest && latest !== current);
}

/* 页面开了很多天才点按需加载的面板，旧脚本可能已经清掉，重试没有用，要刷新。
   其它错误一律用 fallback：投稿填到一半时叫人刷新会丢内容。 */
export async function toastLoadFailure(error, fallback) {
  if (MODULE_ERROR.test(error?.message || '') && await pageOutdated().catch(() => false)) {
    toast('网站已更新，刷新页面后再打开', '!', { label: '刷新', onClick: () => location.reload(), duration: 10_000 });
    return;
  }
  toast(fallback, '!');
}
