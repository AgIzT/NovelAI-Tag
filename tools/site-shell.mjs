// 线上首页引用 site/assets/dist/ 里的合并脚本与首屏合并样式。本地预览、编辑、本地版和归档改读原始模块与分拆样式，改完刷新就生效。
// 与 tools/site_shell.py 同一套规则，tools/test_site_bundle.mjs 会核对两边结果一致。
const SOURCE_STYLES = [
  '<link rel="stylesheet" href="assets/tokens.css">',
  '<link rel="stylesheet" href="assets/ui-kit.css">',
  '<link rel="stylesheet" href="assets/styles.css">',
  '<link rel="stylesheet" href="assets/community-actions.css">',
  '<link rel="stylesheet" href="assets/community-hub.css" data-community-online>',
  '<link rel="stylesheet" href="assets/community-detail.css" data-community-online>',
  '<link rel="stylesheet" href="assets/artist-pick.css">',
  '<link rel="stylesheet" href="assets/account.css">',
  '<link rel="stylesheet" href="assets/icons.css">',
];

const RULES = [
  [/assets\/dist\/ui-ko-([a-z]+)-[0-9a-f]{8}\.json/g, 'assets/ui-locales/ko/$1.json'],
  [/^[ \t]*<meta name="panel-css" content="assets\/[\w-]+\.css" data-src="assets\/dist\/lazy-[\w-]+\.css">[ \t]*\r?\n/gm, ''],
  [/^[ \t]*<meta name="site-version" content="[^"]*">[ \t]*\r?\n/gm, ''],
  [/^[ \t]*<link rel="modulepreload"[^>]*href="assets\/dist\/[^"]+">[ \t]*\r?\n/gm, ''],
  [
    /<link rel="stylesheet" href="assets\/dist\/first-screen-[0-9a-f]+\.css">(\r?\n)[ \t]*<link rel="stylesheet" href="assets\/dist\/community-online-[0-9a-f]+\.css" data-community-online>/g,
    (_, eol) => SOURCE_STYLES.join(eol),
  ],
  [/assets\/dist\/first-screen-prewarm-[0-9a-f]+\.js/g, 'assets/first-screen-prewarm.js'],
  [/assets\/dist\/main-[0-9a-f]+\.js/g, 'assets/app.js'],
];

export function sourceIndex(html) {
  return RULES.reduce((text, [pattern, value]) => text.replace(pattern, value), html);
}
