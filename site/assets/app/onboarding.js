import { t as uiText } from './ui-language.js';
import { $ } from './utils.js';
import { openMask, closeMask, trapFocus } from './modal.js';

export const ONBOARDING_STORAGE_KEY = 'fadian-onboarding-v1-done';

const initialRouteUrl = hasRouteStateInUrl();
const CUR = '<svg class="ob-cur" viewBox="0 0 24 24"><path d="M5 2.5l13 8-5.4 1.3-3 5.7z" fill="#2a2d3a" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const STEPS = [
  {
    cls: 'obs-1',
    scene: `<div class="ob-grid"><i></i><i></i><i class="ob-t"></i><i></i></div><div class="ob-ck"><svg viewBox="0 0 24 24"><path d="M5 12l4 4 10-10" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>${CUR}`,
    title: '看图，点一下就复制',
    mobileTitle: '点卡片查看，点星星收藏',
    mobileBody: '点卡片打开详情，在详情里复制提示词、查看原图或反馈问题。标题旁的星星用于收藏。',
    body: '这里是社区整理的 NovelAI 提示词法典图鉴。看中哪张例图，点卡片就复制它的正向提示词，直接粘进 NovelAI。',
  },
  {
    cls: 'obs-3',
    scene: `<div class="ob-searchbox"><b>本书</b><i></i><span></span></div><div class="ob-searchscope"><i>本书</i><b>全站</b></div>${CUR}`,
    title: '多本法典随时切，也能全站搜',
    body: '点顶栏书名切换法典；搜索栏左侧可在「本书」和「全站」间切换。',
  },
  {
    cls: 'obs-2',
    scene: `<div class="ob-dim"></div><div class="ob-card"><span class="ob-pic"></span><span class="ob-zoom"><svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="6"/><path d="M14.5 14.5 20 20"/></svg></span></div><div class="ob-info"><u></u><u></u><u></u></div><div class="ob-nai"><i>NAI</i><s></s></div><div class="ob-big"></div>${CUR}`,
    title: '要原参数？放大获取原图拖进 NAI',
    mobileBody: '有原图的词条，点卡片打开详情，再点「查看原图」。列表缩略图不含生成参数。',
    body: '列表是缩略图，不含参数。有原图的词条，点图右上角放大加载原图，再把大图拖进 NovelAI，多数能读出生成参数。',
  },
  {
    cls: 'obs-4',
    scene: `<div class="ob-card"><b></b></div><div class="ob-panel"><u></u><u></u></div><div class="ob-fb">!</div>${CUR}`,
    title: '有问题，点反馈',
    mobileBody: '词条有错、图打不开或复制不对，在详情的「⋯」里点「反馈此图」。',
    body: '词条有错、图打不开或复制不对，鼠标移到卡片上，点「!」。',
  },
];

let step = 0;
let prompted = false;

export function setupOnboarding() {
  const mask = $('#onboarding');
  if (!mask) return;
  $('#onboardingSkip')?.addEventListener('click', finishOnboarding);
  $('#onboardingBack')?.addEventListener('click', () => {
    step = Math.max(0, step - 1);
    renderOnboardingStep();
  });
  $('#onboardingNext')?.addEventListener('click', () => {
    if (step >= STEPS.length - 1) {
      finishOnboarding();
      return;
    }
    step += 1;
    renderOnboardingStep();
  });
  mask.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      finishOnboarding();
      return;
    }
    trapFocus(ev, mask);
  });
}

export function maybeShowOnboarding() {
  // 独立本地版由可编辑 Demo 直接教学，通用的线上浏览/反馈引导会造成误导。
  if (document.body.classList.contains('local-edition')) return;
  if (prompted || initialRouteUrl || isOnboardingDone()) return;
  if (document.querySelector('.settings-mask.show')) return;
  return openOnboarding();
}

export function openOnboarding({ trigger = document.activeElement, historyMode = 'push' } = {}) {
  // 本地发行版不含线上社区与反馈能力，手动入口也不能把通用引导带回来。
  if (document.body.classList.contains('local-edition')) return false;
  const mask = $('#onboarding');
  if (!mask) return false;
  prompted = true;
  step = 0;
  renderOnboardingStep();
  if (!mask.classList.contains('show')) openMask(mask, trigger, { historyMode });
  return true;
}

function finishOnboarding() {
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, '1');
  } catch {}
  prompted = true;
  closeMask($('#onboarding'));
}

function isOnboardingDone() {
  try {
    return localStorage.getItem(ONBOARDING_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function renderOnboardingStep() {
  const item = STEPS[step];
  if (!item) return;
  const scene = $('#onboardingScene');
  if (scene) {
    scene.className = 'onboarding-scene ' + item.cls;
    scene.innerHTML = item.scene;
    for (const label of scene.querySelectorAll('.ob-searchbox b, .ob-searchscope i, .ob-searchscope b')) {
      label.textContent = uiText(label.textContent);
    }
  }
  const mobile = window.innerWidth <= 600;
  $('#onboardingTitle').textContent = uiText(mobile && item.mobileTitle || item.title);
  $('#onboardingBody').textContent = uiText(mobile && item.mobileBody || item.body);
  $('#onboardingStep').textContent = `${step + 1} / ${STEPS.length}`;
  const back = $('#onboardingBack');
  const next = $('#onboardingNext');
  if (back) back.disabled = step === 0;
  if (next) next.textContent = uiText(step >= STEPS.length - 1 ? '知道了' : '下一步');
  document.querySelectorAll('.onboarding-dot').forEach((dot, i) => {
    dot.classList.toggle('active', i === step);
  });
}

function hasRouteStateInUrl() {
  const params = new URLSearchParams(location.search);
  const hash = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
  // c/p 是短链形态，codex/path 是旧形态，/share/ 是词条深链——任何一种都算"有人给了目标"。
  if (location.pathname.split('/').filter(Boolean)[0] === 'share') return true;
  return ['c', 'codex', 'p', 'path', 'q', 'entry'].some(key => {
    if (key === 'path') return params.getAll('path').some(Boolean);
    return Boolean(params.get(key));
  }) || Boolean(hash.get('entry'));
}
