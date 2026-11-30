# -*- coding: utf-8 -*-
"""登录前人机验证（Cloudflare Turnstile）的服务端密钥：粘贴进来，上传到正式和预览两个 Pages 环境。
  py -3 tools/turnstile_secret.py
密钥在 Cloudflare 后台 → Turnstile → 对应组件的「设置」里复制。输入时不回显，不打印、不写文件，经 stdin 交给 wrangler。
站点密钥（公开的那串）写在仓库根 wrangler.jsonc 的 TURNSTILE_SITE_KEY；开关是同一处的 ACCOUNT_HUMAN_CHECK。"""
import getpass
import re
import sys

from account_secrets import put_secret

SECRET_RE = re.compile(r'^0x[0-9A-Za-z_-]{20,80}$')


def main():
    print('粘贴 Turnstile 组件的服务端密钥（Secret Key，以 0x 开头），粘贴后按回车。输入时屏幕上不显示。')
    value = getpass.getpass('服务端密钥：').strip()
    if not value:
        print('没有输入，什么也没改。')
        return 1
    if not SECRET_RE.match(value):
        print('格式不对：服务端密钥以 0x 开头、中间没有空格。确认复制的是 Secret Key（不是 Site Key）后重试。')
        return 1
    for env in ('preview', 'production'):
        put_secret('TURNSTILE_SECRET', value, env)
    print()
    print('完成。两个环境都要重新部署一次才会读到新密钥。')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:  # 给双击运行的人看原因
        print('出错：%s' % error)
        sys.exit(1)
