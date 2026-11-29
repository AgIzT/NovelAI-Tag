# -*- coding: utf-8 -*-
"""发信实测：分别用两个已开通发信的域名，给你填的邮箱各发一封验证码样式的邮件。
  py -3 tools/mail_test.py
发出去后自己看每个邮箱：在收件箱还是垃圾箱、隔了多久到。用 wrangler 的登录发信，不需要 API 令牌。
收件地址只在本次运行里使用，不保存。只用标准库。"""
import random
import shutil
import subprocess
import sys
import time

DOMAINS = ('naitag.com', 'quicktagcloud.com')
FROM_NAME = '法典图鉴'


def send(npx, sender, to, code, domain):
    subject = '法典图鉴登录验证码 %s' % code
    text = '\n'.join([
        '验证码：%s' % code, '', '10 分钟内有效，只能用一次。', '不是你本人操作的话，忽略这封邮件。', '',
        '（发信实测：这封来自 %s）' % domain,
    ])
    command = [npx, '--yes', 'wrangler@4', 'email', 'sending', 'send', '--from', sender, '--from-name', FROM_NAME,
               '--to', to, '--subject', subject, '--text', text]
    result = subprocess.run(command, text=True, encoding='utf-8', errors='replace',
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    lines = [line.strip() for line in result.stdout.splitlines() if line.strip() and 'WARNING' not in line]
    return result.returncode == 0, lines[-1] if lines else ''


def main():
    npx = shutil.which('npx') or shutil.which('npx.cmd')
    if not npx:
        print('找不到 npx，先安装 Node.js')
        return 1
    print('填要收测试邮件的邮箱（如 QQ、163、Gmail 各一个），多个用逗号隔开：')
    raw = input('收件邮箱：').strip()
    emails = [part.strip() for part in raw.replace('，', ',').replace(' ', ',').split(',') if part.strip()]
    if not emails:
        print('没有填邮箱，已退出')
        return 0
    print()
    for domain in DOMAINS:
        for email in emails:
            code = '%06d' % random.randint(0, 999999)
            started = time.time()
            ok, detail = send(npx, 'noreply@' + domain, email, code, domain)
            mark = '已发出' if ok else '没发出'
            print('· %s → %s：%s，验证码 %s（%.1f 秒）%s' % (domain, email, mark, code, time.time() - started,
                                                       '' if ok else '\n    ' + detail))
    print()
    print('去各个邮箱看：每封在收件箱还是垃圾箱、多久到的。把结果告诉 agent，用来决定发件域名。')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:
        print('出错：%s' % error)
        sys.exit(1)
