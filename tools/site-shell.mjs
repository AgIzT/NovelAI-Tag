// 线上首页引用 site/assets/dist/ 里的合并脚本。本地预览、编辑、本地版和归档改读原始模块，改完刷新就生效。
// 与 tools/site_shell.py 同一套规则，tools/test_site_bundle.mjs 会核对两边结果一致。
const RULES = [
  [/^[ \t]*<meta name="site-version" content="[^"]*">[ \t]*\r?\n/gm, ''],
  [/^[ \t]*<link rel="modulepreload"[^>]*href="assets\/dist\/[^"]+">[ \t]*\r?\n/gm, ''],
  [/assets\/dist\/first-screen-prewarm-[0-9a-f]+\.js/g, 'assets/first-screen-prewarm.js'],
  [/assets\/dist\/main-[0-9a-f]+\.js/g, 'assets/app.js'],
];

export function sourceIndex(html) {
  return RULES.reduce((text, [pattern, value]) => text.replace(pattern, value), html);
}
