# -*- coding: utf-8 -*-
"""把线上首页还原成读原始模块与原始样式的写法。

线上首页引用 site/assets/dist/ 里的合并脚本与首屏合并样式。本地预览、编辑、本地版和归档改读原始文件，改完刷新就生效。
与 tools/site-shell.mjs 同一套规则，tools/test_site_bundle.mjs 会核对两边结果一致。
"""
import re
import sys

SOURCE_STYLES = (
    '<link rel="stylesheet" href="assets/tokens.css">',
    '<link rel="stylesheet" href="assets/ui-kit.css">',
    '<link rel="stylesheet" href="assets/styles.css">',
    '<link rel="stylesheet" href="assets/community-actions.css">',
    '<link rel="stylesheet" href="assets/community-hub.css" data-community-online>',
    '<link rel="stylesheet" href="assets/community-detail.css" data-community-online>',
    '<link rel="stylesheet" href="assets/artist-pick.css">',
    '<link rel="stylesheet" href="assets/account.css">',
    '<link rel="stylesheet" href="assets/icons.css">',
)

RULES = (
    (re.compile(r"assets/dist/ui-ko-([a-z]+)-[0-9a-f]{8}\.json"), r"assets/ui-locales/ko/\1.json"),
    (re.compile(r'^[ \t]*<meta name="panel-css" content="assets/[\w-]+\.css" data-src="assets/dist/lazy-[\w-]+\.css">[ \t]*\r?\n', re.M), ""),
    (re.compile(r'^[ \t]*<meta name="site-version" content="[^"]*">[ \t]*\r?\n', re.M), ""),
    (re.compile(r'^[ \t]*<link rel="modulepreload"[^>]*href="assets/dist/[^"]+">[ \t]*\r?\n', re.M), ""),
    (
        re.compile(
            r'<link rel="stylesheet" href="assets/dist/first-screen-[0-9a-f]+\.css">(\r?\n)'
            r'[ \t]*<link rel="stylesheet" href="assets/dist/community-online-[0-9a-f]+\.css" data-community-online>'
        ),
        lambda m: m.group(1).join(SOURCE_STYLES),
    ),
    (re.compile(r"assets/dist/first-screen-prewarm-[0-9a-f]+\.js"), "assets/first-screen-prewarm.js"),
    (re.compile(r"assets/dist/main-[0-9a-f]+\.js"), "assets/app.js"),
)


def source_index(html):
    """收 str 或 bytes，返回同类型。没有合并脚本的旧首页原样返回。"""
    if isinstance(html, bytes):
        return source_index(html.decode("utf-8")).encode("utf-8")
    for pattern, repl in RULES:
        html = pattern.sub(repl, html)
    return html


if __name__ == "__main__":
    sys.stdout.buffer.write(source_index(sys.stdin.buffer.read()))
