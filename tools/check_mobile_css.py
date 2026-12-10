"""手机端样式守卫：静态扫 site/assets 的 CSS，拦下四类反复出现的手机端写法。

用法：
  python tools/check_mobile_css.py                    只报基线之外的新问题；有就以 1 退出
  python tools/check_mobile_css.py --all              列出全部命中（含基线里已知的）
  python tools/check_mobile_css.py --update-baseline  把当前全部命中写成新基线

规则（为什么拦、怎么改，见 docs/经验/界面一致性验收.md「手机与触屏」）：
  touch-blanket     触屏 / 手机媒体查询里给「某容器下所有 button」写 min-height/height ≥ 40px。
                    会把筛选胶囊、小按钮一起撑成气球；按控件角色分别给 34 / 38 / 44。
  bare-vh           height / min-height / max-height 用 vh 却没有同属性的 dvh 覆写。
                    手机浏览器工具栏伸缩时底边会被裁。
  fixed-no-safe-area  手机宽度下贴底的 position:fixed 件，同一规则里没有 env(safe-area-inset-bottom)。
  mid-breakpoint    421–899px 之间、断点表以外的 max/min-width。手机 / 平板切换只用 600（601）与 760（761）；
                    侧栏抽屉用 799（800），与 state.js 的 SIDEBAR_DRAWER_MEDIA 同步。

基线（tools/fixtures/mobile_css_baseline.json）记的是 2026-12 建检查时已经存在的写法，
只拦新增；修掉一处后跑 --update-baseline 让基线变小。键里不含行号，挪位置不算新问题。
"""
from __future__ import annotations

import argparse
import collections
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
ASSETS = ROOT / 'site' / 'assets'
BASELINE = ROOT / 'tools' / 'fixtures' / 'mobile_css_baseline.json'
# 旧后台（admin.css，阶段 5 删除）与本地编辑器（edit.css，只在本机）不在手机端范围内。
SKIP = {'admin.css', 'edit.css', 'tokens.css'}
ALLOWED_MID = {600, 601, 760, 761, 799, 800}

COMMENT = re.compile(r'/\*.*?\*/', re.S)
PHONE_MEDIA = re.compile(r'max-width\s*:\s*(\d+(?:\.\d+)?)px')
WIDTH_MEDIA = re.compile(r'(max|min)-width\s*:\s*(\d+(?:\.\d+)?)px')
COARSE = re.compile(r'pointer\s*:\s*coarse|hover\s*:\s*none')
DECL = re.compile(r'(?:^|;)\s*([-\w]+)\s*:\s*([^;]*)')
VH = re.compile(r'(?<![\w.-])\d*\.?\d+vh\b')
PX = re.compile(r'(\d+(?:\.\d+)?)px')


def css_files() -> list[pathlib.Path]:
    files = [p for p in sorted(ASSETS.glob('*.css')) if p.name not in SKIP]
    files += sorted((ASSETS / 'admin2').glob('*.css'))
    return files


def strip_comments(text: str) -> str:
    return COMMENT.sub(lambda m: re.sub(r'[^\n]', ' ', m.group(0)), text)


def blocks(text: str):
    """逐个产出 (外层 at-rule 列表, 选择器, 本块自己的声明, 行号)。只认大括号，够用于站内手写 CSS。"""
    stack: list[tuple[str, int]] = []
    start = 0
    for index, char in enumerate(text):
        if char == '{':
            prelude = text[start:index]
            if ';' in prelude:
                prelude = prelude.rsplit(';', 1)[1]
            stack.append((prelude.strip(), index + 1))
            start = index + 1
        elif char == '}':
            if not stack:
                start = index + 1
                continue
            prelude, body_start = stack.pop()
            if not prelude.startswith('@'):
                body = re.sub(r'[^{}]*\{[^{}]*\}', '', text[body_start:index])
                line = text.count('\n', 0, body_start) + 1
                yield [p for p, _ in stack if p.startswith('@')], prelude, body, line
            start = index + 1


def declarations(body: str) -> list[tuple[str, str]]:
    return [(m.group(1).lower(), m.group(2).strip()) for m in DECL.finditer(body)]


def is_phone(media: list[str]) -> bool:
    for prelude in media:
        if not prelude.startswith('@media') or 'min-width' in prelude and 'max-width' not in prelude:
            continue
        for value in PHONE_MEDIA.findall(prelude):
            if float(value) <= 760:
                return True
    return False


def is_touch(media: list[str]) -> bool:
    return any(prelude.startswith('@media') and COARSE.search(prelude) for prelude in media)


def last_compound(selector: str) -> str:
    depth, cut = 0, 0
    for index, char in enumerate(selector):
        if char in '([':
            depth += 1
        elif char in ')]':
            depth -= 1
        elif depth == 0 and (char.isspace() or char in '>+~'):
            cut = index + 1
    return selector[cut:].strip()


def split_selectors(prelude: str) -> list[str]:
    parts, depth, start = [], 0, 0
    for index, char in enumerate(prelude):
        if char in '([':
            depth += 1
        elif char in ')]':
            depth -= 1
        elif char == ',' and depth == 0:
            parts.append(prelude[start:index])
            start = index + 1
    parts.append(prelude[start:])
    return [re.sub(r'\s+', ' ', p).strip() for p in parts if p.strip()]


def bare_button(selector: str) -> bool:
    """「容器 后代空格 button」才算通配；`列表>button` 这类直接子项通常是同一角色的行，不算。"""
    compound = last_compound(selector)
    head = re.split(r'[:\[]', compound, 1)[0]
    before = selector[:len(selector) - len(compound)].rstrip()
    return head == 'button' and bool(before) and not before.endswith(('>', '+', '~'))


def desktop_only(media: list[str]) -> bool:
    for prelude in media:
        if prelude.startswith('@media') and 'max-width' not in prelude:
            if any(float(v) >= 601 for v in re.findall(r'min-width\s*:\s*(\d+(?:\.\d+)?)px', prelude)):
                return True
    return False


def fixed_selectors(texts: list[str]) -> set[str]:
    fixed = set()
    for text in texts:
        for media, prelude, body, _ in blocks(text):
            if any(n == 'position' and v.startswith('fixed') for n, v in declarations(body)):
                fixed.update(split_selectors(prelude))
    return fixed


def scan_file(path: pathlib.Path, fixed: set[str]) -> list[dict]:
    text = strip_comments(path.read_text(encoding='utf-8'))
    rel = path.relative_to(ASSETS).as_posix()
    found = []

    def add(rule: str, key: str, line: int, detail: str) -> None:
        found.append({'rule': rule, 'file': rel, 'key': key, 'line': line, 'detail': detail})

    seen_media = set()
    for media, prelude, body, line in blocks(text):
        decls = declarations(body)
        props = {name for name, _ in decls}
        phone = is_phone(media)
        touch = is_touch(media)
        selectors = split_selectors(prelude)
        for at in media:
            if not at.startswith('@media'):
                continue  # @container 按组件自身宽度，不属于设备断点
            for kind, value in WIDTH_MEDIA.findall(at):
                number = float(value)
                if 421 <= number <= 899 and int(number) not in ALLOWED_MID and (at, kind, value) not in seen_media:
                    seen_media.add((at, kind, value))
                    add('mid-breakpoint', f'{kind}-width:{value}px', line, re.sub(r'\s+', ' ', at))
        if phone or touch:
            for name, value in decls:
                if name not in ('min-height', 'height', 'min-block-size', 'block-size'):
                    continue
                sizes = [float(v) for v in PX.findall(value)]
                if not sizes or max(sizes) < 40:
                    continue
                for selector in selectors:
                    if bare_button(selector):
                        add('touch-blanket', f'{selector} {{{name}}}', line, f'{name}:{value}')
        for name, value in decls:
            if desktop_only(media) or name not in ('height', 'min-height', 'max-height') or not VH.search(value):
                continue
            if any(n == name and re.search(r'\d(?:dvh|svh|lvh)\b', v) for n, v in decls):
                continue
            add('bare-vh', f'{prelude.strip()[:120]} {{{name}}}', line, f'{name}:{value}')
        if phone and 'bottom' in props:
            is_fixed = any(n == 'position' and v.startswith('fixed') for n, v in decls) or (
                'position' not in props and any(sel in fixed for sel in selectors))
            bottom = next((v for n, v in decls if n == 'bottom'), '')
            if is_fixed and PX.search(bottom) and 'safe-area-inset-bottom' not in body:
                add('fixed-no-safe-area', f'{prelude.strip()[:120]}', line, f'bottom:{bottom}')
    return found


def key_of(item: dict) -> str:
    return f"{item['rule']}|{item['file']}|{item['key']}"


def load_baseline() -> collections.Counter:
    if not BASELINE.is_file():
        return collections.Counter()
    data = json.loads(BASELINE.read_text(encoding='utf-8'))
    return collections.Counter({k: int(v) for k, v in data.get('known', {}).items()})


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--all', action='store_true', help='列出全部命中，含基线已知项')
    parser.add_argument('--update-baseline', action='store_true', help='把当前全部命中写成基线')
    args = parser.parse_args()

    files = css_files()
    fixed = fixed_selectors([strip_comments(p.read_text(encoding='utf-8')) for p in files])
    found = [item for path in files for item in scan_file(path, fixed)]
    counts = collections.Counter(key_of(item) for item in found)
    if args.update_baseline:
        BASELINE.parent.mkdir(parents=True, exist_ok=True)
        payload = {'note': '已知存量，只拦新增；修掉后跑 --update-baseline。见 tools/check_mobile_css.py。',
                   'known': dict(sorted(counts.items()))}
        BASELINE.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        print(f'baseline updated: {sum(counts.values())} known findings')
        return 0

    baseline = load_baseline()
    budget = collections.Counter(baseline)
    new = []
    for item in found:
        key = key_of(item)
        if budget[key] > 0:
            budget[key] -= 1
        else:
            new.append(item)
    stale = sum(v for v in budget.values() if v > 0)
    shown = found if args.all else new
    for item in shown:
        flag = '' if item in new else '（基线）'
        print(f"{item['file']}:{item['line']}  [{item['rule']}]{flag}  {item['key']}  ← {item['detail']}")
    if stale:
        print(f'note: 基线里有 {stale} 项已经修掉，可以跑 --update-baseline 收小基线')
    if new:
        print(f'FAIL: {len(new)} new mobile CSS finding(s); 已知存量 {sum(baseline.values())}')
        return 1
    print(f'OK: no new mobile CSS findings (known {sum(baseline.values()) - stale}).')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
