import { adminApi, mutateCommunity } from './api.js';
import { setButtonBusy, shakeInvalid } from '../app/ui-motion.js';

export function bindTopicEditor(onError) {
  const button = document.getElementById('communityTopicBtn'), dialog = document.getElementById('communityTopicDialog');
  if (!button || !dialog) return;
  const form = dialog.querySelector('form'), title = form.elements.title, tag = form.elements.tag;
  const message = dialog.querySelector('[role=status]'), save = form.querySelector('[type=submit]');
  const refresh = form.querySelector('[data-topic-refresh]'), clear = form.querySelector('[data-topic-clear]');
  let revision = null, ticket = 0, saving = null;
  function controls(phase = '') {
    const locked = Boolean(phase) || revision == null;
    title.readOnly = tag.readOnly = locked;
    clear.disabled = save.disabled = locked;
    refresh.disabled = Boolean(phase);
    setButtonBusy(refresh, phase === 'load');
    setButtonBusy(save, phase === 'save');
  }
  async function load() {
    const run = ++ticket;
    revision = null; controls('load'); message.textContent = '正在读取…';
    try {
      // 写入途中可关窗。重新打开时读取该次保存完成后的版本。
      if (saving) await saving.catch(() => {});
      if (run !== ticket || !dialog.open) return;
      const {topic} = await adminApi('/api/admin/community/topic');
      if (run !== ticket || !dialog.open) return;
      revision = topic.revision; title.value = topic.title; tag.value = topic.tag;
      message.textContent = '';
    } catch (error) {
      if (run !== ticket) return;
      if (error.unauthorized) { dialog.close(); onError(error); }
      else message.textContent = error.message;
    } finally { if (run === ticket && dialog.open) controls(); }
  }
  button.onclick = () => { form.reset(); dialog.showModal(); void load(); };
  dialog.querySelector('[data-topic-close]').onclick = () => dialog.close();
  refresh.onclick = load;
  clear.onclick = () => { title.value = ''; tag.value = ''; message.textContent = ''; title.focus(); };
  dialog.onclose = () => {
    if (!dialog.open) { ticket++; message.textContent = ''; }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving || revision == null) return;
    if (Boolean(title.value.trim()) !== Boolean(tag.value.trim())) {
      message.textContent = '请同时填写主题与标签，或同时清空。';
      const missing = title.value.trim() ? tag : title;
      missing.focus(); shakeInvalid(missing); return;
    }
    const run = ticket;
    controls('save'); message.textContent = '正在保存…';
    try {
      saving = mutateCommunity('topic', {title:title.value.trim(), tag:tag.value.trim(), revision});
      await saving;
      if (run === ticket && dialog.open) dialog.close();
    } catch (error) {
      if (run !== ticket) return;
      if (error.unauthorized) { dialog.close(); onError(error); }
      else if (error.status === 409) {
        revision = null; message.textContent = '话题刚被修改。点「重新读取」后再保存。';
      } else message.textContent = error.message;
    } finally { saving = null; if (run === ticket && dialog.open) controls(); }
  };
}
