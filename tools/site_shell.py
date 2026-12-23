# -*- coding: utf-8 -*-
"""把线上首页还原成读原始模块的写法。

线上首页引用 site/assets/dist/ 里的合并脚本。本地预览、编辑、本地版和归档改读原始模块，改完刷新就生效。
与 tools/site-shell.mjs 同一套规则，tools/test_site_bundle.mjs 会核对两边结果一致。
"""
import re
import sys

RULES = (
    (re.compile(r'^[ \t]*<meta name="site-version" content="[^"]*">[ \t]*\r?\n', re.M), ""),
    (re.compile(r'^[ \t]*<link rel="modulepreload"[^>]*href="assets/dist/[^"]+">[ \t]*\r?\n', re.M), ""),
    (re.compile(r"assets/dist/first-screen-prewarm-[0-9a-f]+\.js"), "assets/first-screen-prewarm.js"),
    (re.compile(r"assets/dist/main-[0-9a-f]+\.js"), "assets/app.js"),
)


def source_index(html):
    """收 str 或 bytes，返回同类型。没有合并脚本的旧首页原样返回。"""
    if isinstance(html, bytes):
        return source_index(html.decode("utf-8")).encode("utf-8")
    for pattern, value in RULES:
        html = pattern.sub(value, html)
    return html


if __name__ == "__main__":
    sys.stdout.buffer.write(source_index(sys.stdin.buffer.read()))
