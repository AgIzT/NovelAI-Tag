import { writePreference } from './preferences-storage.js';
import { configureMask } from './modal.js';
import { isKorean, markUiMode, uiReloadChecks } from './ui-language.js';

const preference = 'fadian-ui-locale';
let token = 0;

// 只检查刷新后确实可能丢失的状态。普通搜索、已保存的中转站和隐藏的默认字段不阻止切换。
function pendingReason() {
  if (uiReloadChecks.submission?.()) return 'submission';
  if (uiReloadChecks.relay?.pending()) return 'relay';
  if (document.getElementById('feedbackDesc')?.value.trim() || document.getElementById('feedbackContact')?.value.trim()
    || document.querySelector('#feedbackSubmit[aria-busy="true"]')) return 'feedback';
  return '';
}

const warnings = {
  submission: ['还有未完成的投稿。刷新会丢失草稿或中断提交。', '아직 제출이 끝나지 않은 작품이 있습니다. 새로고침하면 초안이 사라지거나 제출이 중단될 수 있습니다.'],
  relay: ['中转站的内容尚未保存，请先回中转站检查。', '작업실에 저장되지 않은 내용이 있습니다. 작업실에서 먼저 확인해 주세요.'],
  feedback: ['反馈尚未提交完成，刷新可能会丢失已填写的内容。', '피드백 전송이 완료되지 않았습니다. 새로고침하면 작성한 내용이 사라질 수 있습니다.'],
};

export async function chooseUi(mode, korean, box, words) {
  const mask = box.closest('#settings');
  if (!mask?.classList.contains('show')) return;
  const id = ++token;
  const active = () => id === token && mask.classList.contains('show');
  const note = box.querySelector('#languageStatus');
  const choices = box.querySelector('.lang-choices');
  const ko = isKorean();
  const say = (zh, kr) => {
    note.lang = ko ? 'ko' : 'zh-CN';
    note.textContent = ko ? kr : zh;
    note.hidden = false;
    box.scrollIntoView({ block: 'nearest' });
  };
  const dismiss = () => {
    choices.hidden = note.hidden = true;
    choices.replaceChildren();
    note.textContent = '';
  };
  dismiss();
  let refreshing = false;
  configureMask(mask, { onClose() {
    if (!refreshing) ++token;
    dismiss();
  } });
  const save = () => {
    // 跟随浏览器时只移除手动选择，不能把浏览器判断出的语言存成手动偏好。
    if (!writePreference(preference, mode === 'auto' ? null : mode, { announce: false })) {
      say('无法保存设置。', '설정을 저장할 수 없습니다.');
      return false;
    }
    markUiMode(box, mode);
    dismiss();
    return true;
  };
  if (korean === ko) { save(); return; }

  // 仅有风险时提供延期和取消。两项都不强制刷新，也不清空业务草稿。
  const defer = reason => {
    const later = document.createElement('button');
    const cancel = document.createElement('button');
    later.type = cancel.type = 'button';
    later.className = 'panel-action is-primary';
    cancel.className = 'panel-action';
    later.dataset.apply = 'later';
    cancel.dataset.apply = 'cancel';
    later.textContent = ko ? '다음에 적용' : '下次打开时应用';
    cancel.textContent = ko ? '취소' : '取消';
    later.onclick = () => { if (active() && save()) ++token; };
    cancel.onclick = () => { if (active()) { ++token; dismiss(); } };
    choices.replaceChildren(later, cancel);
    choices.hidden = false;
    say(...warnings[reason]);
  };

  if (korean) {
    const timer = setTimeout(() => {
      if (active()) say('正在加载韩语…', '한국어 번역을 불러오는 중…');
    }, 300);
    let data;
    try { data = await words; } finally { clearTimeout(timer); }
    if (!active()) return;
    if (!data) { say('韩语加载失败，请重试。', '한국어 번역을 불러오지 못했습니다. 다시 시도해 주세요.'); return; }
  }
  const relay = uiReloadChecks.relay;
  if (relay?.pending()) {
    let saved = false;
    try { saved = await relay.flush(); } catch { /* 保存失败时保留当前页 */ }
    if (!active()) return;
    if (!saved) { defer('relay'); return; }
  }
  const reason = pendingReason();
  if (reason) { defer(reason); return; }
  if (!save()) return;

  // 先让原有设置层退出历史记录，再在同一地址重载。退出期间出现新草稿时保留当前页。
  refreshing = true;
  document.getElementById('settingsClose').click();
  const start = performance.now();
  const reload = () => {
    if (id !== token || performance.now() - start > 1800) return;
    if (mask.hidden) {
      if (!pendingReason()) location.reload();
    } else requestAnimationFrame(reload);
  };
  requestAnimationFrame(reload);
}
