// 后台与主站分开加载。首次加载失败时仍能刷新重试。
const root = document.getElementById('admin');
try {
  const { mountAdmin } = await import('./generated/admin.js');
  mountAdmin(root);
} catch (error) {
  console.error('管理后台加载失败', error);
  const panel = document.createElement('div');
  panel.className = 'gate';
  const message = document.createElement('div');
  message.className = 'card';
  message.setAttribute('role', 'alert');
  message.textContent = '管理后台没有加载成功。';
  const retry = document.createElement('button');
  retry.className = 'btn';
  retry.textContent = '刷新页面';
  retry.onclick = () => location.reload();
  message.append(retry);
  panel.append(message);
  root.replaceChildren(panel);
}
