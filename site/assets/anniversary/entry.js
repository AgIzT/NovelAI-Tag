/* 三周年贺页入口（临时活动）：所长四本法典的横幅右侧撕开一道口子，点进 3rd.quicktagcloud.com。
 *
 * 下架：git revert 加入它的那个提交，不用重新打包。全部内容就是本文件夹和 beta-banner.js 末尾加载它的两行，
 * 没有改动首页、其它模块、公共样式和打包产物，也不写本地存储。
 * 万一忘了撤，过了 END 也不再显示。
 */
(() => {
  const URL_ = 'https://3rd.quicktagcloud.com/';
  const END = '2027-02-01T00:00:00+08:00';
  const BOOKS = new Set(['suozhang', 'suozhang_nai5', 'suozhang_r18', 'suozhang_nai5_r18']);
  const HERE = document.currentScript.src.replace(/[^/]*$/, '');
  if (Date.now() >= Date.parse(END)) return;

  /* ---------- 撕痕 ---------- */
  const noise = seed => {
    let a = seed;
    const v = Array.from({ length: 256 }, () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
    });
    return x => {
      const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
      return v[i & 255] * (1 - u) + v[(i + 1) & 255] * u;
    };
  };
  // 从上到下一条毛边，每 2px 一个点；上下各多出 4px，由外框裁齐
  const edge = ([x0, x1], h, seed, [big, mid, fine]) => {
    const a = noise(seed), b = noise(seed + 1), c = noise(seed + 2);
    return Array.from({ length: Math.round(h / 2) + 5 }, (_, i) => {
      const y = i * 2 - 4;
      return [x0 + (x1 - x0) * i * 2 / (h + 8) + a(y / 31) * big + b(y / 10) * mid + c(y / 3) * fine, y];
    });
  };
  const line = p => p.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  const ring = (l, r) => `${line(l)}${line([...r].reverse()).replace('M', 'L')}Z`;
  const shift = (p, d) => p.map(([x, y]) => [x + d, y]);

  function tear(cls, { w, h, left, right, rough, fibre, open, top }) {
    let l = edge(left, h, 31, rough), r = edge(right, h, 57, rough);
    const a = noise(8), b = noise(12), c = noise(9);
    let l2 = l.map(([x, y]) => [x + fibre * (.75 + .45 * a(y / 9) + .2 * c(y / 3)), y]);
    let r2 = r.map(([x, y]) => [x - fibre * (.55 + .4 * b(y / 8) + .2 * c(y / 3)), y]);
    if (top) {   // 口子没到卡片上沿：上边也是撕出来的
      const cut = p => p.filter(q => q[1] > top + 2), n = noise(77), m = noise(78), t = [], t2 = [];
      [l, l2, r, r2] = [l, l2, r, r2].map(cut);
      for (let x = r[0][0]; x > l[0][0]; x -= 2) {
        const y = top + n(x / 13) * 1.8 + m(x / 4) * .8;
        t.push([x, y]);
        t2.push([x, y + fibre * (.6 + .35 * m(x / 7))]);
      }
      l = t.concat(l);
      l2 = t2.concat(l2);
    }
    const side = (g, inner, outer, area) => ({
      shade: `<g class="${g}"><path class="anniv-shade" d="${line(inner)}"/></g>`,
      paper: `<g class="${g}"><path class="anniv-fibre" d="${area}"/><path class="anniv-lip" d="${line(outer)}"/></g>`,
    });
    const L = side('is-l', l2, l, ring(l, l2)), R = side('is-r', r2, r, ring(r2, r));
    const wide = ring(shift(l, -open), shift(r, open));
    return `<span class="anniv-tear ${cls}" style="width:${w}px;height:${h}px;--open:${open}px;--shut:path('${ring(l, r)}');--wide:path('${wide}')">` +
      `<span class="anniv-hole"><img src="${HERE}peek.webp" alt="" decoding="async"><svg>${L.shade}${R.shade}</svg></span>` +
      `<svg>${L.paper}${R.paper}</svg></span>`;
  }

  const css = `
.codex-banner>.anniv{position:absolute;right:128px;top:0;bottom:3px;width:246px;color:var(--text);text-decoration:none;opacity:0;transition:opacity var(--dur-medium) ease;-webkit-tap-highlight-color:transparent}
.codex-banner>.anniv.is-ready{opacity:1}
.codex-banner>.anniv:focus-visible{outline:2px solid var(--accent);outline-offset:-2px;border-radius:8px}
.anniv-mark{position:absolute;left:-96px;top:26px;width:138px;height:auto;transform:rotate(-7deg)}
body.dark .anniv-mark{filter:brightness(1.55) saturate(.85)}
.anniv-say{display:none;position:absolute;left:0;bottom:5px;font-size:12px;font-weight:700;line-height:17px;white-space:nowrap}
.anniv-tear{position:absolute;right:0;bottom:0;overflow:hidden}
.anniv-tear.is-small{display:none;transform-origin:100% 100%}
.anniv-hole{position:absolute;inset:0;clip-path:var(--shut);transition:clip-path var(--dur-long) var(--ease-out)}
.anniv-hole img{position:absolute;max-width:none;height:auto;transition:transform var(--dur-story) var(--ease-out)}
.is-big .anniv-hole img{left:-22px;top:-49px;width:252px}
.is-small .anniv-hole img{left:-14px;top:-66px;width:148px}
.anniv-tear svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;fill:none}
.anniv-tear g{transition:transform var(--dur-long) var(--ease-out)}
.anniv-shade{stroke:#120826;stroke-opacity:.5;stroke-width:9;filter:blur(4px)}
.anniv-fibre{fill:#f8efdd}
.anniv-lip{stroke:rgba(94,70,36,.42);stroke-width:.9}
body.dark .anniv-fibre{fill:#d8ccb8}
body.dark .anniv-lip{stroke:rgba(0,0,0,.6)}
.anniv:focus-visible .anniv-hole{clip-path:var(--wide)}
.anniv:focus-visible .is-l{transform:translateX(calc(var(--open)*-1))}
.anniv:focus-visible .is-r{transform:translateX(var(--open))}
@media (hover:hover){
  .anniv:hover .anniv-hole{clip-path:var(--wide)}
  .anniv:hover .anniv-hole img{transform:translateY(-3%) scale(1.05)}
  .anniv:hover .is-l{transform:translateX(calc(var(--open)*-1))}
  .anniv:hover .is-r{transform:translateX(var(--open))}
}
.codex-banner>.banner-info:has(~.anniv){padding-right:470px}
/* 断点按横幅内容宽（不含左右内边距）：先收邮戳，再换成贴底的小口子，最后按手机排 */
@container codex-banner (max-width:1047px){
  .anniv-mark{display:none}
  .codex-banner>.banner-info:has(~.anniv){padding-right:300px}
}
@container codex-banner (max-width:879px){
  .anniv-tear.is-big{display:none}
  .anniv-tear.is-small{display:block;transform:scale(1.9)}
  .codex-banner>.banner-info:has(~.anniv){padding-right:40px}
}
@container codex-banner (max-width:579px){.anniv-tear.is-small{transform:scale(1.4)}}
@container codex-banner (max-width:535px){
  .codex-banner>.anniv{left:114px;right:126px;top:auto;width:auto;height:44px}
  .anniv-say{display:block}
  .anniv-tear.is-small{transform:none}
}
@media (max-width:600px){   /* 与 styles.css 横幅的手机断点一致 */
  .anniv-mark,.anniv-tear.is-big{display:none}
  .anniv-say,.anniv-tear.is-small{display:block}
  .anniv-tear.is-small{transform:none}
  .codex-banner>.anniv{left:67px;right:auto;top:auto;width:min(calc(100% - 173px),220px);height:44px}
  .codex-banner>.banner-info:has(~.anniv){padding-right:30px}
}
@container codex-banner (max-width:339px){.anniv-tear.is-small{transform:scale(.85)}}
@container codex-banner (max-width:309px){.anniv-tear.is-small{display:none}}
`;

  let html = '', broken = false;
  function mount(banner) {
    if (broken || !BOOKS.has(banner.dataset.identity) || !banner.firstElementChild || banner.querySelector(':scope>.anniv')) return;
    if (!html) {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.append(style);
      html = `<img class="anniv-mark" src="${HERE}postmark.webp" alt="" decoding="async">` +
        tear('is-big', { w: 246, h: 133, left: [94, 12], right: [220, 142], rough: [7, 3.4, 1.5], fibre: 8, open: 13 }) +
        tear('is-small', { w: 118, h: 36, left: [18, 5], right: [110, 97], rough: [2.4, 1.4, .8], fibre: 3.2, open: 3, top: 4 });
    }
    const label = document.documentElement.lang === 'ko' ? '3주년 축하 페이지' : '三周年贺页';
    const link = document.createElement('a');
    link.className = 'anniv';
    link.href = URL_;
    link.target = '_blank';
    link.rel = 'noopener';
    link.title = label;
    link.setAttribute('aria-label', label);
    link.innerHTML = `${html}<span class="anniv-say">${label}</span>`;
    // 图到了再露面；图没到就一直不出现，不留破图
    link.querySelector('.anniv-hole img').decode().then(() => link.classList.add('is-ready'), () => { broken = true; link.remove(); });
    banner.append(link);
  }

  const banner = document.getElementById('codexBanner');
  if (!banner) return;
  // 横幅每次换书都会整块重画，画完补挂一次
  new MutationObserver(() => mount(banner)).observe(banner, { childList: true, attributes: true, attributeFilter: ['data-identity'] });
  mount(banner);
})();
