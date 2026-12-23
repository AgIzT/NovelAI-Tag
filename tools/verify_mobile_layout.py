"""手机布局巡检：触屏模拟下在 360 / 375 / 430 宽量几个主要页面（680 宽只量首页和侧栏抽屉），报出空间浪费和按钮问题。

用法：
  python tools/verify_mobile_layout.py                    跑全部页面；有基线之外的新问题以 1 退出
  python tools/verify_mobile_layout.py --only hub|lightbox 只跑名字含这些片段的页面
  python tools/verify_mobile_layout.py --update-baseline  把这次全部命中写成新基线

起一个隔离的本地预览（community_hub_preview.mjs --atlas，演示共创稿 + 本地法典数据）和无头 Chrome，
不碰真实账号、收藏和生产。报告与截图写到 output/mobile-layout/<时间>/。

量的东西（阈值是报警线，不是设计规定；超了报出来给人看）：
  overflow             页面横向溢出
  big-small-pill       带框控件高 ≥ 40px 且字号 ≤ 13px（被通配触控高度撑大的胶囊）
  small-target         纯图标按钮任一边 < 30px，或带字按钮高 < 26px（伪元素外扩的点击区算在内）
  float-over-panel     菜单 / 筛选 / 侧栏打开时，右下悬浮钮仍露在外面
  topbar-right-gap     顶栏最后一个按钮右侧空出 > 16px
  menu-detached        「更多」菜单右缘离顶栏右缘 > 16px
  search-narrow        展开的搜索框可输入宽度不到框宽一半
  duplicate-solid-cta  同屏两颗同文案的实心主色按钮
  card-foot-tall       共创卡底栏高 > 40px
  title-narrow         卡片标题可用宽 < 60px
  first-card-low       首张卡片顶边低于视口 60%
  badge-low            收藏卡角标离卡片顶边 > 40px

基线在 tools/fixtures/mobile_layout_baseline.json，只拦新增。键是「页面|视口|规则|元素」，不含文案和坐标。
"""
from __future__ import annotations

import argparse
import collections
import json
import shutil
import sys
import time
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from verify_ui import (  # noqa: E402
    CDP, ROOT, CheckFailed, disable_motion, find_free_port, install_error_capture, log, navigate,
    now_stamp, page_ws_url, settle, start_chrome, start_preview, url_ok, wait_for,
)

BASELINE = ROOT / 'tools' / 'fixtures' / 'mobile_layout_baseline.json'
VIEWPORTS = ((360, 800), (375, 812), (430, 932))
SMALL_SCREEN = (375, 667)
# 侧栏抽屉到 799px：折叠屏、小平板竖屏走的是电脑顶栏 + 抽屉侧栏，单独量一档
TABLET = (680, 900)

PRESET = """try{
  localStorage.setItem('fadian-onboarding-v1-done','1');
  localStorage.setItem('fadian-resume-prompt-dismissed-v1','1');
  localStorage.setItem('fadian-nsfw-ok','0');
  localStorage.setItem('fadian-sidebar','closed');
}catch(e){}"""

PROBE = r"""
((opts) => {
  const out = [];
  const add = (rule, el, detail) => out.push({ rule, target: el ? sel(el) : '-', detail: String(detail ?? '') });
  const sel = el => {
    if (!el || !el.tagName) return '-';
    if (el.id) return el.tagName.toLowerCase() + '#' + el.id;
    const cls = [...el.classList].filter(c => !/^(is-|on$|active|show|ui-press|copied|done)/.test(c)).slice(0, 2);
    return el.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : '');
  };
  const shown = el => {
    if (!el) return false;
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'
      && Number(cs.opacity) > 0.05 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  };
  const onTop = el => {
    const r = el.getBoundingClientRect();
    const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
    const y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
    const hit = document.elementFromPoint(x, y);
    return !!hit && (hit === el || el.contains(hit) || hit.contains(el));
  };
  const alpha = color => {
    const text = String(color);
    if (text === 'transparent') return 0;
    const slash = text.match(/\/\s*([\d.]+)(%?)\s*\)$/);
    if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
    const m = text.match(/rgba\(([^)]+)\)/);
    return m ? Number(m[1].split(/[ ,]+/).filter(Boolean)[3] ?? 1) : 1;
  };
  const resolve = value => {
    const probe = document.createElement('i');
    probe.style.cssText = 'position:fixed;left:-9px;top:-9px;width:1px;height:1px;background:' + value;
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  };
  const accent = resolve('var(--accent)');
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) add('overflow', doc, doc.scrollWidth - doc.clientWidth + 'px');

  const controls = [...document.querySelectorAll('button, a[href], [role=button], summary, label.icon-btn')]
    .filter(el => shown(el) && getComputedStyle(el).display !== 'inline' && onTop(el));
  const seenBig = new Set(), seenSmall = new Set();
  for (const el of controls) {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    const text = (el.textContent || '').trim();
    const framed = parseFloat(cs.borderTopWidth) > 0 && alpha(cs.borderTopColor) > 0.05 || alpha(cs.backgroundColor) > 0.05;
    if (text && framed && r.height >= 40 && parseFloat(cs.fontSize) <= 13 && !seenBig.has(sel(el))) {
      seenBig.add(sel(el)); add('big-small-pill', el, `${Math.round(r.height)}px/${cs.fontSize}`);
    }
    const iconOnly = !text || text.length <= 1;
    // 用透明伪元素外扩的点击区也算（界面一致性验收「只想扩点击区时用伪元素外扩」）
    let hitW = r.width, hitH = r.height;
    for (const part of ['::before', '::after']) {
      const ps = getComputedStyle(el, part);
      if (ps.content === 'none' || ps.position !== 'absolute' || ps.pointerEvents === 'none') continue;
      hitW = Math.max(hitW, parseFloat(ps.width) || 0);
      hitH = Math.max(hitH, parseFloat(ps.height) || 0);
    }
    const small = iconOnly ? Math.min(hitW, hitH) < 30 : hitH < 26;
    if (small && !seenSmall.has(sel(el))) {
      seenSmall.add(sel(el)); add('small-target', el, `${Math.round(r.width)}x${Math.round(r.height)}`);
    }
  }

  if (opts.panel) {
    const panel = document.querySelector(opts.panel);
    if (shown(panel)) {
      for (const btn of document.querySelectorAll('.float-btn, .resume-prompt.is-floating')) {
        if (shown(btn)) add('float-over-panel', btn, opts.panel);
      }
    } else {
      add('panel-not-open', null, opts.panel);
    }
  }

  const topbar = document.querySelector('.topbar');
  if (opts.topbar && shown(topbar)) {
    const tb = topbar.getBoundingClientRect();
    const right = Math.max(...[...topbar.querySelectorAll('.topbar-actions > *, .topbar-actions .icon-btn')]
      .filter(shown).map(el => el.getBoundingClientRect().right), 0);
    const pad = parseFloat(getComputedStyle(topbar).paddingRight) || 0;
    const gap = Math.round(tb.right - pad - right);
    if (right && gap > 16) add('topbar-right-gap', topbar, gap + 'px');
  }
  if (opts.menu) {
    const menu = document.querySelector(opts.menu);
    if (shown(menu) && shown(topbar)) {
      const gap = Math.round(topbar.getBoundingClientRect().right - menu.getBoundingClientRect().right);
      if (gap > 16) add('menu-detached', menu, gap + 'px');
    }
  }
  if (opts.search) {
    const input = document.querySelector(opts.search);
    if (shown(input)) {
      const cs = getComputedStyle(input);
      // 输入框的 clientWidth 在 Chrome 里不是内边距盒宽，按外框宽减内边距和边框算可打字宽度
      const box = input.getBoundingClientRect().width;
      const usable = box - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
        - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
      if (usable < box / 2) add('search-narrow', input, `${Math.round(usable)}/${Math.round(box)}px`);
    }
  }
  if (opts.cta) {
    const solid = [...document.querySelectorAll('button')].filter(b => shown(b)
      && getComputedStyle(b).backgroundColor === accent && (b.textContent || '').trim());
    const byText = {};
    for (const b of solid) (byText[b.textContent.trim()] ||= []).push(b);
    for (const [text, list] of Object.entries(byText)) {
      if (list.length > 1) add('duplicate-solid-cta', list[0], `${text} ×${list.length}: ${list.map(sel).join(' + ')}`);
    }
  }
  if (opts.cardFoot) {
    const feet = [...document.querySelectorAll(opts.cardFoot)].filter(shown);
    const tall = feet.map(f => f.getBoundingClientRect().height).filter(h => h > 40);
    if (tall.length) add('card-foot-tall', feet[0], Math.round(Math.max(...tall)) + 'px');
  }
  if (opts.titles) {
    // 平板沿用桌面 flex 布局，短画师名的自然宽度可能不足 60px，右侧却有大段空白。
    // 只在有疑问时临时追加长标题量可用宽度，保持原节点和绑定，截屏前原样恢复。
    let narrow = null;
    for (const el of [...document.querySelectorAll(opts.titles)].filter(shown)) {
      let width = el.clientWidth;
      if (!width || width >= 60) continue;
      if (el.scrollWidth <= width && el.scrollHeight <= el.clientHeight) {
        const sample = document.createTextNode('标题宽度测试'.repeat(3));
        try { el.append(sample); width = el.clientWidth; }
        finally { sample.remove(); }
      }
      if (width < 60 && (!narrow || width < narrow.width)) narrow = { el, width };
    }
    if (narrow) add('title-narrow', narrow.el, narrow.width + 'px');
  }
  if (opts.firstCard) {
    const card = [...document.querySelectorAll(opts.firstCard)].find(c => c.getBoundingClientRect().height > 0);
    if (card) {
      const ratio = card.getBoundingClientRect().top / innerHeight;
      if (ratio > 0.6) add('first-card-low', card, Math.round(ratio * 100) + '%');
    }
  }
  if (opts.badges) {
    for (const card of [...document.querySelectorAll(opts.badges.card)].filter(shown).slice(0, 6)) {
      const badge = card.querySelector(opts.badges.badge);
      if (shown(badge)) {
        const offset = Math.round(badge.getBoundingClientRect().top - card.getBoundingClientRect().top);
        if (offset > 40) { add('badge-low', badge, offset + 'px'); break; }
      }
    }
  }
  return { findings: out, coarse: matchMedia('(pointer:coarse)').matches, width: innerWidth, height: innerHeight };
})
"""


def js(value) -> str:
    return json.dumps(value, ensure_ascii=False)


def click(cdp: CDP, selector: str) -> None:
    ok = cdp.eval(f"(() => {{ const el = document.querySelector({js(selector)}); if (!el) return false; el.click(); return true; }})()")
    if not ok:
        raise CheckFailed(f'找不到 {selector}')


def cards_ready(selector: str = '#masonry .card') -> str:
    return f"document.querySelectorAll({js(selector)}).length > 0 && document.readyState === 'complete'"


class Sweep:
    def __init__(self, cdp: CDP, base: str, out_dir: Path):
        self.cdp, self.base, self.out_dir = cdp, base, out_dir
        self.findings: list[dict] = []
        self.surfaces: list[dict] = []

    def viewport(self, width: int, height: int) -> None:
        self.cdp.command('Emulation.setDeviceMetricsOverride',
                         {'width': width, 'height': height, 'deviceScaleFactor': 1, 'mobile': True})
        self.cdp.command('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 5})
        self.size = (width, height)

    def open(self, query: str, ready: str) -> None:
        navigate(self.cdp, self.base + query)
        wait_for(self.cdp, ready, f'{query} ready', timeout=25)
        if not self.cdp.eval("matchMedia('(pointer:coarse)').matches"):
            raise CheckFailed('触屏模拟没生效：pointer:coarse 不成立')
        settle(self.cdp, 700)

    def measure(self, name: str, **opts) -> None:
        result = self.cdp.eval(f'({PROBE})({js(opts)})', timeout=15)
        vp = f'{self.size[0]}x{self.size[1]}'
        shot = self.out_dir / 'shots' / f'{name}-{vp}.png'
        shot.parent.mkdir(parents=True, exist_ok=True)
        import base64
        data = self.cdp.command('Page.captureScreenshot', {'format': 'png'}, timeout=15)['data']
        shot.write_bytes(base64.b64decode(data))
        errors = self.cdp.eval('window.__qaErrors || []') or []
        for item in result['findings']:
            item.update(surface=name, viewport=vp)
            self.findings.append(item)
        self.surfaces.append({'surface': name, 'viewport': vp, 'count': len(result['findings']),
                              'shot': shot.relative_to(self.out_dir).as_posix(), 'errors': errors[:5]})
        log(f'  {name:<16} {vp:<8} {len(result["findings"])} finding(s)')


SURFACES = {}


def surface(name):
    def wrap(func):
        SURFACES[name] = func
        return func
    return wrap


@surface('home')
def s_home(sw: Sweep) -> None:
    sw.open('', cards_ready())
    sw.measure('home', topbar=True, titles='#masonry .card .card-title', firstCard='#masonry .card')


@surface('more-menu')
def s_more(sw: Sweep) -> None:
    sw.open('', cards_ready())
    click(sw.cdp, '#moreBtn')
    settle(sw.cdp, 400)
    sw.measure('more-menu', panel='#moreMenu', menu='#moreMenu')


@surface('sidebar')
def s_sidebar(sw: Sweep) -> None:
    sw.open('', cards_ready())
    sw.cdp.eval("document.querySelector('#sidebar')?.classList.contains('closed') && document.querySelector('#menuBtn').click(); true")
    settle(sw.cdp, 500)
    sw.measure('sidebar', panel='#sidebar')


@surface('search')
def s_search(sw: Sweep) -> None:
    sw.open('', cards_ready())
    click(sw.cdp, '#mobileSearchBtn')
    settle(sw.cdp, 400)
    sw.measure('search', search='#search')
    click(sw.cdp, '#searchFilterBtn')
    settle(sw.cdp, 400)
    sw.measure('search-filter', panel='#searchFilterPanel')


@surface('compact')
def s_compact(sw: Sweep) -> None:
    sw.cdp.eval("localStorage.setItem('fadian-density','compact'); true")
    try:
        sw.open('', cards_ready())
        sw.measure('compact', titles='#masonry .card .card-title')
    finally:
        sw.cdp.eval("localStorage.removeItem('fadian-density'); true")


@surface('lightbox')
def s_lightbox(sw: Sweep) -> None:
    sw.open('?codex=suozhang', cards_ready('#masonry .card:not(.no-img)'))
    click(sw.cdp, '#masonry .card:not(.no-img)')
    wait_for(sw.cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", 'lightbox opens')
    settle(sw.cdp, 700)
    sw.measure('lightbox', cta=True)


@surface('artist-lightbox')
def s_artist(sw: Sweep) -> None:
    sw.open('?codex=artist_nai5_personal', cards_ready('#masonry .card:not(.no-img)'))
    click(sw.cdp, '#masonry .card:not(.no-img)')
    wait_for(sw.cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", 'artist lightbox opens')
    settle(sw.cdp, 700)
    sw.measure('artist-lightbox', cta=True)


@surface('hub')
def s_hub(sw: Sweep) -> None:
    sw.open('?c=community', cards_ready('#masonry .hub-card'))
    sw.measure('hub', topbar=True, cardFoot='#masonry .hub-card .card-foot', firstCard='#masonry .hub-card')


@surface('submissions')
def s_submissions(sw: Sweep) -> None:
    # 只有机审退回才显示复审小按钮。只在当前预览页提供两条模拟回执，不提交投稿。
    sw.open('?c=community', cards_ready('#masonry .hub-card'))
    sw.cdp.eval("""(() => {
      const rows = [
        {id:'layout-pending', title:'傍晚的山谷', status:'pending', stage:'manual'},
        {id:'layout-review', title:'海边的灯塔', status:'rejected', aiRejected:true, reason:'请核对图片与提示词'}
      ];
      const key = row => 'fadian-community-owner-v1:' + row.id;
      for (const [i, row] of rows.entries()) localStorage.setItem(key(row),
        JSON.stringify({id:row.id, title:row.title, ownerToken:'fixture', createdAt:Date.now()-i}));
      const original = window.fetch;
      window.fetch = (url, opts) => {
        if (url !== '/api/community-owner') return original(url, opts);
        const {id, action} = JSON.parse(opts.body);
        const row = rows.find(r => r.id === id);
        return Promise.resolve(Response.json({ok:Boolean(row && action === 'status'), ...row}));
      };
      window.clearLayoutReceipts = () => {
        window.fetch = original;
        rows.forEach(row => localStorage.removeItem(key(row)));
      };
    })()""")
    try:
        click(sw.cdp, '#communityHubNav [data-my-submissions-open]')
        wait_for(sw.cdp, "Boolean(document.querySelector('.msb-card .state-rejected'))", 'review card')
        settle(sw.cdp, 300)
        sw.measure('submissions', firstCard='.msb-card')
        click(sw.cdp, 'button.msb-card[data-ms-drawer="layout-review"]')
        wait_for(sw.cdp, """Boolean(document.querySelector('.msb-drawer [data-owner-action="appeal"]'))""", 'appeal button')
        settle(sw.cdp, 300)
        sw.measure('submissions-appeal')
    finally:
        sw.cdp.eval('window.clearLayoutReceipts()')


# 投稿窗口与读图窗口：两者的触控高度按控件角色各自定（小胶囊 30 / 34px），
# 12-08 曾因通配 44px 规则权重升高被撑回气球，这里各拍一档防再犯
ADD_DEMO_FILES = """(async (selector, n) => { const blob = await (await fetch('/demo/return.png')).blob();
  const dt = new DataTransfer(); for (let i = 0; i < n; i++) dt.items.add(new File([blob], 'img' + i + '.png', { type: 'image/png' }));
  const input = document.querySelector(selector); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })"""


@surface('composer')
def s_composer(sw: Sweep) -> None:
    sw.open('?c=community', cards_ready('#masonry .hub-card'))
    click(sw.cdp, '[data-open-submit]')
    wait_for(sw.cdp, "Boolean(document.querySelector('#subFile'))", 'composer opens')
    sw.cdp.eval(f"({ADD_DEMO_FILES})('#subFile', 3)")
    wait_for(sw.cdp, "Boolean(document.querySelector('#subWork') && !document.querySelector('#subWork').hidden)", 'composer files')
    wait_for(sw.cdp, "document.querySelectorAll('#subPreviews .sub-select').length === 3", 'three previews')
    settle(sw.cdp, 300)
    # 直接调 click() 检不出移除按钮盖住缩略图中心。点实际坐标，确认仍有三张且选中了第二张。
    point = sw.cdp.eval("""(() => {
      const el = document.querySelectorAll('#subPreviews .sub-select')[1];
      const r = el.getBoundingClientRect();
      return {x:r.left + r.width / 2, y:r.top + r.height / 2};
    })()""")
    sw.cdp.command('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [point]})
    sw.cdp.command('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    wait_for(sw.cdp, """document.querySelectorAll('#subPreviews .sub-select').length === 3 &&
             document.querySelector('#subPreviews [data-pick="1"]')?.getAttribute('aria-pressed') === 'true' &&
             document.querySelector('#subSetCover')?.offsetWidth > 0""", 'tap selects second thumbnail')
    settle(sw.cdp, 500)
    sw.measure('composer')
    sw.cdp.eval("document.querySelector('[data-mode=batch]')?.click(); true")
    settle(sw.cdp, 600)
    sw.measure('composer-batch')


@surface('inspector')
def s_inspector(sw: Sweep) -> None:
    sw.open('?c=community', cards_ready('#masonry .hub-card'))
    sw.cdp.eval("document.dispatchEvent(new CustomEvent('community:inspect', { detail: { historyMode: 'none' } })); true")
    wait_for(sw.cdp, "Boolean(document.querySelector('.community-action-mask .community-inspector input[type=file]'))", 'inspector opens')
    sw.cdp.eval(f"({ADD_DEMO_FILES})('.community-inspector input[type=file]', 1)")
    wait_for(sw.cdp, "Boolean(document.querySelector('.compose-inspect-actions:not([hidden])'))", 'inspector result')
    settle(sw.cdp, 500)
    sw.measure('inspector')


@surface('favorites')
def s_favorites(sw: Sweep) -> None:
    sw.open('', cards_ready('#masonry .card:not(.no-img)'))
    sw.cdp.eval("[...document.querySelectorAll('#masonry .card:not(.no-img) .fav-btn')].slice(0, 4).forEach(b => b.click()); true")
    settle(sw.cdp, 300)
    sw.cdp.eval("document.querySelector('#onlyFav')?.click(); true")
    wait_for(sw.cdp, "document.body.classList.contains('favorites-library-view') && document.querySelectorAll('#masonry .card').length > 0",
             'favorites library')
    settle(sw.cdp, 700)
    sw.measure('favorites', badges={'card': '.favorite-library-card', 'badge': '.card-badges'})
    sw.cdp.eval("localStorage.clear(); " + PRESET.replace('try{', '').replace('}catch(e){}', '') + " true")


def run(cdp: CDP, base: str, out_dir: Path, only: list[str]) -> Sweep:
    cdp.command('Page.enable')
    cdp.command('Runtime.enable')
    install_error_capture(cdp)
    cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source': PRESET})
    sw = Sweep(cdp, base, out_dir)
    names = [n for n in SURFACES if not only or any(part in n for part in only)]
    plan = [(vp, n) for vp in VIEWPORTS for n in names]
    if not only or any(part in 'hub' for part in only):
        plan.append((SMALL_SCREEN, 'hub'))
    plan.append((SMALL_SCREEN, 'home')) if not only or any(part in 'home' for part in only) else None
    plan += [(TABLET, n) for n in ('home', 'sidebar') if not only or any(part in n for part in only)]
    for (width, height), name in plan:
        sw.viewport(width, height)
        try:
            SURFACES[name](sw)
        except Exception as exc:  # 一个页面打不开不拖垮整轮，记成 BLOCKED
            sw.surfaces.append({'surface': name, 'viewport': f'{width}x{height}', 'blocked': str(exc)[:300]})
            log(f'  {name:<16} {width}x{height} BLOCKED: {exc}')
    return sw


def key_of(item: dict) -> str:
    return f"{item['surface']}|{item['viewport']}|{item['rule']}|{item['target']}"


def write_report(out_dir: Path, sw: Sweep, new: list[dict], baseline_total: int) -> None:
    payload = {'surfaces': sw.surfaces, 'findings': sw.findings, 'new': new}
    (out_dir / 'report.json').write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding='utf-8')
    lines = ['# 手机布局巡检', '', f'- 页面 × 视口：{len(sw.surfaces)}；命中 {len(sw.findings)}（基线 {baseline_total}，新增 {len(new)}）', '']
    blocked = [s for s in sw.surfaces if s.get('blocked')]
    if blocked:
        lines += ['## 未能测量', ''] + [f"- {s['surface']} {s['viewport']}：{s['blocked']}" for s in blocked] + ['']
    if new:
        lines += ['## 新增', ''] + [f"- `{i['surface']}` {i['viewport']} **{i['rule']}** `{i['target']}` {i['detail']}" for i in new] + ['']
    lines += ['## 全部命中', '']
    by_rule = collections.defaultdict(list)
    for item in sw.findings:
        by_rule[item['rule']].append(item)
    for rule, items in sorted(by_rule.items()):
        lines.append(f'### {rule}（{len(items)}）')
        lines += [f"- `{i['surface']}` {i['viewport']} `{i['target']}` {i['detail']}" for i in items]
        lines.append('')
    lines += ['## 截图', ''] + [f"- [{s['surface']} {s['viewport']}]({s['shot']})" for s in sw.surfaces if s.get('shot')]
    (out_dir / 'report.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description='手机布局巡检')
    parser.add_argument('--only', default='', help='只跑名字含这些片段的页面，用 | 分隔')
    parser.add_argument('--base-url', help='用已经开着的共创预览（--atlas）；默认自己起一个')
    parser.add_argument('--out-dir', default='')
    parser.add_argument('--update-baseline', action='store_true')
    args = parser.parse_args()
    only = [p for p in args.only.split('|') if p]
    out_dir = Path(args.out_dir).resolve() if args.out_dir else ROOT / 'output' / 'mobile-layout' / now_stamp()
    out_dir.mkdir(parents=True, exist_ok=True)
    base = args.base_url.rstrip('/') + '/' if args.base_url else f'http://127.0.0.1:{find_free_port()}/'
    preview = chrome = cdp = None
    try:
        if args.base_url and not url_ok(base):
            raise CheckFailed(f'指定的预览服务未启动：{base}')
        preview = start_preview(base, community=True)
        port = find_free_port()
        chrome = start_chrome(out_dir, port)
        cdp = CDP(page_ws_url(port, chrome_proc=chrome))
        disable_motion(cdp)
        started = time.time()
        sw = run(cdp, base, out_dir, only)
        counts = collections.Counter(key_of(i) for i in sw.findings)
        if args.update_baseline:
            if only:
                raise CheckFailed('--update-baseline 要跑全部页面，不能带 --only')
            BASELINE.write_text(json.dumps({'note': '已知存量，只拦新增；见 tools/verify_mobile_layout.py。',
                                            'known': dict(sorted(counts.items()))}, ensure_ascii=False, indent=1) + '\n',
                                encoding='utf-8')
            log(f'baseline updated: {sum(counts.values())} known findings')
        known = collections.Counter()
        if BASELINE.is_file():
            known = collections.Counter(json.loads(BASELINE.read_text(encoding='utf-8')).get('known', {}))
        budget = collections.Counter(known)
        new = []
        for item in sw.findings:
            if budget[key_of(item)] > 0:
                budget[key_of(item)] -= 1
            else:
                new.append(item)
        write_report(out_dir, sw, new, sum(known.values()))
        blocked = [s for s in sw.surfaces if s.get('blocked')]
        fixed = sum(v for k, v in budget.items() if v > 0 and (not only or any(p in k.split('|')[0] for p in only)))
        log(f'Report: {out_dir / "report.md"}  ({time.time() - started:.0f}s)')
        if fixed:
            log(f'note: 基线里有 {fixed} 项这次没再出现，可以 --update-baseline 收小')
        if blocked:
            log(f'BLOCKED: {len(blocked)} 个页面没测到')
            return 1
        if new:
            log(f'FAIL: {len(new)} new mobile layout finding(s)')
            for item in new[:20]:
                log(f"  {item['surface']} {item['viewport']} [{item['rule']}] {item['target']} {item['detail']}")
            return 1
        log('PASS: no new mobile layout findings')
        return 0
    except Exception as exc:
        (out_dir / 'fatal.txt').write_text(traceback.format_exc(), encoding='utf-8')
        log(f'[FATAL] {exc}')
        return 1
    finally:
        if cdp:
            cdp.close()
        if chrome:
            chrome.terminate()
            try:
                chrome.wait(timeout=10)
            except Exception:
                pass
            # 隔离 profile 有近百 MB，报告和截图留下，profile 不留
            shutil.rmtree(out_dir / 'chrome-profile', ignore_errors=True)
        if preview:
            preview.terminate()


if __name__ == '__main__':
    raise SystemExit(main())
