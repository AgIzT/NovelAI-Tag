# -*- coding: utf-8 -*-
"""账号系统的 Pages 密钥：生成 ACCOUNT_SECRET，存进 Windows 凭据管理器，再交给 wrangler 上传。
  py -3 tools/account_secrets.py          生成或读取两份 ACCOUNT_SECRET（正式 / 预览）并上传；再填预览测试邮箱
  py -3 tools/account_secrets.py --check  只看凭据管理器里有没有，不上传
  py -3 tools/account_secrets.py --share-production  预览环境改用正式环境那份（内测站连正式账号库时用）
⚠ ACCOUNT_SECRET 用来算邮箱摘要，启用后不能更换：凭据管理器里已有时只重新上传，绝不重新生成。
密钥和邮箱都不打印、不写文件，经 stdin 交给 `wrangler pages secret put`。只用标准库。"""
import ctypes
import os
import secrets
import shutil
import subprocess
import sys
from ctypes import wintypes

PROJECT = 'novelai-tag'
TARGETS = {
    'production': 'NovelAI-Tag/account-secret-production',
    'preview': 'NovelAI-Tag/account-secret-preview',
}
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CRED_TYPE_GENERIC, CRED_PERSIST_LOCAL_MACHINE = 1, 2


class CREDENTIAL(ctypes.Structure):
    _fields_ = [('Flags', wintypes.DWORD), ('Type', wintypes.DWORD), ('TargetName', wintypes.LPWSTR),
                ('Comment', wintypes.LPWSTR), ('LastWritten', wintypes.FILETIME), ('CredentialBlobSize', wintypes.DWORD),
                ('CredentialBlob', ctypes.POINTER(ctypes.c_ubyte)), ('Persist', wintypes.DWORD),
                ('AttributeCount', wintypes.DWORD), ('Attributes', ctypes.c_void_p), ('TargetAlias', wintypes.LPWSTR),
                ('UserName', wintypes.LPWSTR)]


def _advapi():
    return ctypes.WinDLL('advapi32', use_last_error=True)


def write_secret(target, value):
    blob = value.encode('utf-8')
    buf = (ctypes.c_ubyte * len(blob)).from_buffer_copy(blob)
    cred = CREDENTIAL(Type=CRED_TYPE_GENERIC, TargetName=target, CredentialBlobSize=len(blob),
                      CredentialBlob=ctypes.cast(buf, ctypes.POINTER(ctypes.c_ubyte)), Persist=CRED_PERSIST_LOCAL_MACHINE,
                      UserName='novelai-tag')
    if not _advapi().CredWriteW(ctypes.byref(cred), 0):
        raise OSError('写入凭据失败，错误码 %d' % ctypes.get_last_error())


def read_secret(target):
    advapi = _advapi()
    pointer = ctypes.POINTER(CREDENTIAL)()
    if not advapi.CredReadW(target, CRED_TYPE_GENERIC, 0, ctypes.byref(pointer)):
        return None
    try:
        cred = pointer.contents
        return bytes(cred.CredentialBlob[:cred.CredentialBlobSize]).decode('utf-8')
    finally:
        advapi.CredFree(pointer)


def ensure_secret(env):
    target = TARGETS[env]
    value = read_secret(target)
    if value:
        print('· %s：凭据管理器里已有，沿用原值' % env)
        return value
    value = secrets.token_urlsafe(48)
    write_secret(target, value)
    if read_secret(target) != value:
        raise OSError('凭据写入后读回不一致')
    print('· %s：已生成新密钥并存进凭据管理器（%s）' % (env, target))
    return value


def put_secret(name, value, env):
    npx = shutil.which('npx') or shutil.which('npx.cmd')
    if not npx:
        raise OSError('找不到 npx，先安装 Node.js')
    command = [npx, '--yes', 'wrangler@4', 'pages', 'secret', 'put', name, '--project-name', PROJECT, '--env', env]
    result = subprocess.run(command, input=value + '\n', text=True, encoding='utf-8', cwd=REPO,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    ok = result.returncode == 0 and ('Success' in result.stdout or 'success' in result.stdout.lower())
    if not ok:
        tail = '\n'.join(line for line in result.stdout.splitlines()[-6:] if value not in line)
        raise OSError('上传 %s（%s）失败：\n%s' % (name, env, tail))
    print('· 已上传 %s 到 %s 环境' % (name, env))


def ask_allowlist():
    print()
    print('预览环境只给下面这些邮箱发验证码。填你自己的测试邮箱，多个用逗号隔开；直接回车跳过。')
    raw = input('测试邮箱：').strip()
    emails = [part.strip().lower() for part in raw.replace('，', ',').replace(' ', ',').split(',') if part.strip()]
    bad = [email for email in emails if '@' not in email or '.' not in email.split('@')[-1]]
    if bad:
        raise ValueError('这些邮箱格式不对：%s' % '、'.join(bad))
    return emails


def main():
    if sys.platform != 'win32':
        print('只能在 Windows 上运行（要用凭据管理器）')
        return 1
    if '--check' in sys.argv:
        for env, target in TARGETS.items():
            print('· %s：%s' % (env, '已保存' if read_secret(target) else '没有'))
        return 0
    if '--share-production' in sys.argv:
        # 内测站跑在预览环境、连正式账号库时，邮箱摘要必须和正式站算得一样。
        # 同时改写凭据管理器里预览那一格，免得以后不带参数重跑又把预览改回旧密钥（旧的只用于预览测试库，作废）。
        value = read_secret(TARGETS['production'])
        if not value:
            print('凭据管理器里没有正式环境的 ACCOUNT_SECRET，先不带参数运行一次。')
            return 1
        write_secret(TARGETS['preview'], value)
        if read_secret(TARGETS['preview']) != value:
            raise OSError('凭据写入后读回不一致')
        put_secret('ACCOUNT_SECRET', value, 'preview')
        print()
        print('完成：预览环境改用正式环境的 ACCOUNT_SECRET。预览站要重新部署一次才会读到。')
        return 0
    print('ACCOUNT_SECRET 用来算邮箱摘要，启用后不能更换。')
    for env in ('production', 'preview'):
        put_secret('ACCOUNT_SECRET', ensure_secret(env), env)
    emails = ask_allowlist()
    if emails:
        put_secret('ACCOUNT_EMAIL_ALLOWLIST', ','.join(emails), 'preview')
    print()
    print('完成。预览站要重新部署一次才会读到新密钥。')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:  # 给双击运行的人看原因
        print('出错：%s' % error)
        sys.exit(1)
