/* Atlas Icons 统一双色微底动态图标注册表（24×24 网格、1.85px 线宽、.ic-tint 淡底）。
   零构建单源真相：JS 模块动态插图标与动画脉冲统一复用这里，避免各处散写不同粗细的 SVG。 */
import { prefersReducedMotion } from './utils.js';

export const ATLAS_ICONS = Object.freeze({
  menu: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<rect class="ic-tint" x="3.5" y="4.5" width="17" height="15" rx="3"/>'
    + '<path class="ic-menu-top" d="M4.5 6h15"/>'
    + '<path class="ic-menu-mid" d="M4.5 12h15"/>'
    + '<path class="ic-menu-bot" d="M4.5 18h15"/>'
    + '</svg>',
  star: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<path class="ic-tint" d="m12 3.4 2.55 5.16 5.7.83-4.12 4.02.97 5.68L12 16.4l-5.1 2.69.97-5.68L3.75 9.39l5.7-.83L12 3.4Z"/>'
    + '<path class="ic-star-shape" d="m12 3.4 2.55 5.16 5.7.83-4.12 4.02.97 5.68L12 16.4l-5.1 2.69.97-5.68L3.75 9.39l5.7-.83L12 3.4Z"/>'
    + '</svg>',
  bell: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<g class="ic-bell-body">'
    + '<path class="ic-tint" d="M6 9a6 6 0 0 1 12 0c0 4.4 1.8 6 2.5 7H3.5c.7-1 2.5-2.6 2.5-7Z"/>'
    + '<path d="M12 2.5v1.3"/>'
    + '<path d="M6 9a6 6 0 0 1 12 0c0 4.4 1.8 6 2.5 7H3.5c.7-1 2.5-2.6 2.5-7Z"/>'
    + '</g>'
    + '<path class="ic-bell-clapper" d="M9.6 19a2.4 2.4 0 0 0 4.8 0"/>'
    + '</svg>',
  settings: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<g class="ic-gear">'
    + '<circle class="ic-tint" cx="12" cy="12" r="7"/>'
    + '<circle cx="12" cy="12" r="3"/>'
    + '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>'
    + '</g>'
    + '</svg>',
  search: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<g class="ic-lens">'
    + '<circle class="ic-tint" cx="10.8" cy="10.8" r="6.8"/>'
    + '<circle cx="10.8" cy="10.8" r="6.8"/>'
    + '</g>'
    + '<path class="ic-handle" d="m19.8 19.8-4.1-4.1"/>'
    + '</svg>',
  filter: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<rect class="ic-tint" x="3.5" y="4.5" width="17" height="15" rx="3"/>'
    + '<path d="M4 6h16M4 12h16M4 18h16"/>'
    + '<circle class="ic-knob ic-knob-1" cx="9" cy="6" r="2.1"/>'
    + '<circle class="ic-knob ic-knob-2" cx="15" cy="12" r="2.1"/>'
    + '<circle class="ic-knob ic-knob-3" cx="10" cy="18" r="2.1"/>'
    + '</svg>',
  copy: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<path class="ic-copy-back" d="M8.5 8V5.5A1.5 1.5 0 0 1 10 4h8.5A1.5 1.5 0 0 1 20 5.5V14a1.5 1.5 0 0 1-1.5 1.5H16"/>'
    + '<g class="ic-copy-front">'
    + '<rect class="ic-tint" x="4" y="8" width="12" height="12" rx="2"/>'
    + '<rect x="4" y="8" width="12" height="12" rx="2"/>'
    + '</g>'
    + '<path class="ic-copy-check" pathLength="1" d="M5.5 12.6 9.8 16.9 18.6 7.4"/>'
    + '</svg>',
  theme: '<svg class="ai-ico theme-morph" viewBox="0 0 24 24" aria-hidden="true">'
    + '<g class="ic-theme-moon">'
    + '<path class="ic-tint" d="M20 14.5A7.8 7.8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5Z"/>'
    + '<path d="M20 14.5A7.8 7.8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5Z"/>'
    + '</g>'
    + '<path class="ic-theme-spark" d="M17.5 4.2v2.6M16.2 5.5h2.6"/>'
    + '<g class="ic-theme-sun">'
    + '<circle class="ic-tint" cx="12" cy="12" r="4.4"/>'
    + '<circle cx="12" cy="12" r="4.4"/>'
    + '</g>'
    + '<path class="ic-theme-rays" d="M12 2.4v2M12 19.6v2M2.4 12h2M19.6 12h2M5.2 5.2l1.4 1.4M17.4 17.4l1.4 1.4M5.2 18.8l1.4-1.4M17.4 6.6l1.4-1.4"/>'
    + '</svg>',
  eye: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/>'
    + '<circle cx="12" cy="12" r="2.8"/></svg>',
  hide: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<g class="ic-eye">'
    + '<path class="ic-tint" d="M2.5 12s3.5-6.2 9.5-6.2 9.5 6.2 9.5 6.2-3.5 6.2-9.5 6.2S2.5 12 2.5 12Z"/>'
    + '<path d="M2.5 12s3.5-6.2 9.5-6.2 9.5 6.2 9.5 6.2-3.5 6.2-9.5 6.2S2.5 12 2.5 12Z"/>'
    + '<circle class="ic-pupil" cx="12" cy="12" r="2.6"/>'
    + '</g>'
    + '<path class="ic-slash" pathLength="1" d="M4 4l16 16"/>'
    + '</svg>',
  heart: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<g class="ic-heart">'
    + '<path class="ic-tint" d="M12 20.2s-7.4-4.6-9.1-8.9C1.8 8.4 3.6 5 7 5c2 0 3.5 1.1 5 2.8C13.5 6.1 15 5 17 5c3.4 0 5.2 3.4 4.1 6.3-1.7 4.3-9.1 8.9-9.1 8.9Z"/>'
    + '<path class="ic-heart-outline" d="M12 20.2s-7.4-4.6-9.1-8.9C1.8 8.4 3.6 5 7 5c2 0 3.5 1.1 5 2.8C13.5 6.1 15 5 17 5c3.4 0 5.2 3.4 4.1 6.3-1.7 4.3-9.1 8.9-9.1 8.9Z"/>'
    + '</g>'
    + '</svg>',
  dice: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<g class="ic-dice">'
    + '<rect class="ic-tint" x="3.5" y="3.5" width="17" height="17" rx="3.5"/>'
    + '<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/>'
    + '<circle class="ic-solid" cx="8.5" cy="8.5" r="1.25"/>'
    + '<circle class="ic-solid" cx="12" cy="12" r="1.25"/>'
    + '<circle class="ic-solid" cx="15.5" cy="15.5" r="1.25"/>'
    + '</g>'
    + '</svg>',
  top: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<path d="M5.5 5h13"/>'
    + '<g class="ic-top-arrow">'
    + '<circle class="ic-tint" cx="12" cy="14" r="5.5"/>'
    + '<path d="M12 19.5V9.5"/>'
    + '<path d="m7.5 13.8 4.5-4.5 4.5 4.5"/>'
    + '</g>'
    + '</svg>',
  relay: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<g class="ic-relay-card">'
    + '<rect class="ic-tint" x="6.5" y="3.8" width="11" height="6.8" rx="1.6"/>'
    + '<rect x="6.5" y="3.8" width="11" height="6.8" rx="1.6"/>'
    + '<path d="M9.5 7.2h5"/>'
    + '</g>'
    + '<g class="ic-relay-tray">'
    + '<path class="ic-tint" d="M3.8 13.5h16.4v4a2.3 2.3 0 0 1-2.3 2.3H6.1a2.3 2.3 0 0 1-2.3-2.3v-4Z"/>'
    + '<path d="M3.8 13.5v4a2.3 2.3 0 0 0 2.3 2.3h11.8a2.3 2.3 0 0 0 2.3-2.3v-4"/>'
    + '</g>'
    + '</svg>',
  upload: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<g class="ic-up-arrow">'
    + '<circle class="ic-tint" cx="12" cy="9.5" r="5"/>'
    + '<path d="M12 15.2V4.8"/>'
    + '<path d="m7.5 9.2 4.5-4.4 4.5 4.4"/>'
    + '</g>'
    + '<path class="ic-up-tray" d="M4 15.5v2.3A2.2 2.2 0 0 0 6.2 20h11.6a2.2 2.2 0 0 0 2.2-2.2v-2.3"/>'
    + '</svg>',
  trash: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<path class="ic-tint" d="M6 8h12l-.9 10.6a2 2 0 0 1-2 1.8H8.9a2 2 0 0 1-2-1.8L6 8Z"/>'
    + '<path d="M6 8h12l-.9 10.6a2 2 0 0 1-2 1.8H8.9a2 2 0 0 1-2-1.8L6 8Z"/>'
    + '<path d="M10.2 11.8v5M13.8 11.8v5"/>'
    + '<g class="ic-trash-lid">'
    + '<path d="M4 7.5h16"/>'
    + '<path d="M9.2 7.5V5.2A1.2 1.2 0 0 1 10.4 4h3.2a1.2 1.2 0 0 1 1.2 1.2v2.3"/>'
    + '</g>'
    + '</svg>',
  panel: '<svg class="ai-ico lb-fold-panel" viewBox="0 0 24 24" aria-hidden="true">'
    + '<rect class="ic-tint ic-pane-fill" x="14.2" y="4.5" width="6.6" height="15" rx="1.8"/>'
    + '<rect x="3.2" y="4.5" width="17.6" height="15" rx="2.5"/>'
    + '<path class="ic-pane-div" d="M14.2 4.5v15"/>'
    + '</svg>',
  more: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<circle class="ic-solid ic-dot-1" cx="6" cy="12" r="1.75"/>'
    + '<circle class="ic-solid ic-dot-2" cx="12" cy="12" r="1.75"/>'
    + '<circle class="ic-solid ic-dot-3" cx="18" cy="12" r="1.75"/>'
    + '</svg>',
  user: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<circle class="ic-tint" cx="12" cy="8" r="4"/>'
    + '<circle cx="12" cy="8" r="4"/>'
    + '<path d="M5 20a7 7 0 0 1 14 0"/>'
    + '</svg>',
  history: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<circle class="ic-tint" cx="12.5" cy="12" r="7.5"/>'
    + '<path d="M3 12a9 9 0 1 0 3-6.7"/>'
    + '<path d="M3 4v5h5"/>'
    + '<path d="M12 7v5l3 2"/>'
    + '</svg>',
  submissions: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<rect class="ic-tint" x="3.5" y="4.5" width="17" height="15" rx="2.2"/>'
    + '<rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/>'
    + '<path d="M8 10h8M8 14h5"/>'
    + '</svg>',
  logout: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<rect class="ic-tint" x="3.5" y="4" width="6.5" height="16" rx="1.8"/>'
    + '<path d="M9.5 20.5H5.5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h4"/>'
    + '<path d="m16 17 5-5-5-5"/>'
    + '<path d="M21 12H9.5"/>'
    + '</svg>',
  edit: '<svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true">'
    + '<path class="ic-tint" d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7.5 18.5l-4 1 1-4Z"/>'
    + '<path d="M12 20h9"/>'
    + '<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7.5 18.5l-4 1 1-4Z"/>'
    + '</svg>',
});

export function atlasIcon(name, extraClass = '') {
  const svg = ATLAS_ICONS[name] || '';
  if (!svg || !extraClass) return svg;
  return svg.replace('class="ai-ico', `class="ai-ico ${extraClass}`);
}

const pulseTimers = new WeakMap();

export function pulseIcon(element, className, durationMs = 580) {
  if (!element?.classList) return;
  if (prefersReducedMotion() || document.documentElement?.classList?.contains('motion-off')) return;
  const key = `${className}`;
  let map = pulseTimers.get(element);
  if (!map) {
    map = new Map();
    pulseTimers.set(element, map);
  }
  const prev = map.get(key);
  if (prev) clearTimeout(prev);
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
  map.set(key, setTimeout(() => {
    map.delete(key);
    element.classList.remove(className);
  }, durationMs));
}
