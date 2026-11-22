import { adminApi, mutateCommunity } from './api.js';

export function bindTopicEditor(onError) {
  const button = document.getElementById('communityTopicBtn'), dialog = document.getElementById('communityTopicDialog');
  if (!button || !dialog) return;
  const form = dialog.querySelector('form'), title = form.elements.title, tag = form.elements.tag;
  const message = dialog.querySelector('[role=status]'), save = form.querySelector('[type=submit]');
  let revision = null, ticket = 0, busy = false;
  async function load() {
    const run = ++ticket;
    revision = null; save.disabled = true; message.textContent = '正在读取…';
    try {
      const {topic} = await adminApi('/api/admin/community/topic');
      if (run !== ticket || !dialog.open) return;
      revision = topic.revision; title.value = topic.title; tag.value = topic.tag;
      save.disabled = false; message.textContent = '';
    } catch (error) {
      if (run !== ticket) return;
      if (error.unauthorized) { dialog.close(); onError(error); }
      else message.textContent = error.message;
    }
  }
  button.onclick = () => { dialog.showModal(); void load(); };
  dialog.querySelector('[data-topic-close]').onclick = () => dialog.close();
  dialog.querySelector('[data-topic-refresh]').onclick = () => { if (!busy) void load(); };
  dialog.querySelector('[data-topic-clear]').onclick = () => { title.value = ''; tag.value = ''; title.focus(); };
  dialog.onclose = () => { ticket++; message.textContent = ''; };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || revision == null) return;
    if (Boolean(title.value.trim()) !== Boolean(tag.value.trim())) { message.textContent = '请同时填写主题与标签，或同时清空。'; return; }
    const run = ticket;
    busy = true; save.disabled = true;
    try {
      await mutateCommunity('topic', {title:title.value.trim(), tag:tag.value.trim(), revision});
      if (run === ticket && dialog.open) dialog.close();
    } catch (error) {
      if (run !== ticket) return;
      if (error.unauthorized) { dialog.close(); onError(error); }
      else message.textContent = error.status === 409 ? '话题刚被修改。点「重新读取」后再保存。' : error.message;
    } finally { busy = false; if (run === ticket) save.disabled = false; }
  };
}
