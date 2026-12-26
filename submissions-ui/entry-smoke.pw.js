// 从本机共创预览运行。两个入口各自首次打开，验证按需加载和共用历史层。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('请先打开本机共创联调预览');
  const context = await page.context().browser().newContext({ viewport: {width:1366, height:900}, reducedMotion:'reduce' });
  const tab = await context.newPage();
  tab.setDefaultTimeout(7000);
  const errors = [], loads = [];
  tab.on('pageerror', error => errors.push(error.message));
  tab.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/my-submissions|submissions-host|submissions\.js|\/submit(-dialog)?\.js|\/generated\/|\/compose-(core|display)\.js|community-composer\.css/.test(path)) loads.push(path);
  });
  const submit = tab.locator('#communityCodexActions [data-open-submit]');
  const mine = tab.locator('#communityHubNav [data-my-submissions-open]');
  const sheet = tab.locator('#mySubmissionsPanel.show');
  const form = tab.locator('#submitMask.show');
  const layers = () => tab.evaluate(() => history.state?.layers?.map(layer => layer.id) || []);
  try {
    await tab.goto(url.origin + '/?c=community');
    await mine.waitFor();
    await submit.waitFor();
    const initial = [...loads];
    await submit.click();
    await form.waitFor();
    const composer = [...loads];
    await form.locator('[data-close-submit]').click();
    await form.waitFor({state:'hidden'});
    await mine.click();
    await sheet.locator('.my-submissions-empty').waitFor();
    const my = [...loads], fromList = await layers();
    const shared = '/assets/community/generated/vue-runtime.js';
    const hub = '/assets/community/generated/hub.js';
    const create = '/assets/community/generated/composer.js';
    const manage = '/assets/community/generated/my-submissions.js';
    if (initial.length !== 2 || !initial.includes(shared) || !initial.includes(hub)) throw Error('绘集应按需加载筛选组件和 Vue ' + initial);
    if (!composer.includes(create) || !composer.includes(shared) || composer.includes(manage) ||
        composer.includes('/assets/community/submit-dialog.js')) throw Error('新投稿加载了多余的面板或旧模板');
    if (!my.includes(manage) || my.filter(path => path === shared).length !== 1) throw Error('绘集和投稿面板未复用 Vue');
    if (fromList.join() !== 'mySubmissionsPanel') throw Error('打开历史层异常');
    await sheet.locator('.msb-head [data-ms-new-submit]').click();
    await form.waitFor();
    const fromMine = await layers();
    await tab.goBack();
    await form.waitFor({state:'hidden'});
    if (fromMine.join() !== 'submitMask' || (await layers()).length) throw Error('从我的投稿进入表单应只替换一层');
    loads.length = 0;
    await tab.goto(url.origin + '/?c=community');
    await mine.click();
    await sheet.locator('.my-submissions-empty').waitFor();
    if (!loads.includes(manage) || !loads.includes(shared) || loads.includes(create) || !loads.includes('/assets/community/submissions-host.js') ||
        loads.includes('/assets/community/my-submissions.js') ||
        loads.some(path => /\/(submit(-dialog)?|compose-(core|display))\.js/.test(path))) throw Error('查看投稿应只加载自己的面板和共享样式');
    const direct = [...loads];
    await sheet.locator('[data-my-submissions-close]').click();
    await sheet.waitFor({state:'hidden'});
    await mine.click();
    await sheet.waitFor();
    if (loads.length !== direct.length || (await layers()).length !== 1) throw Error('再次打开重复加载或重复压栈');
    // 原生遮罩在两次 requestAnimationFrame 后才回焦，确认按键由该面板接收。
    await sheet.locator(':focus').waitFor();
    await tab.keyboard.press('Escape');
    await sheet.waitFor({state:'hidden'});
    const afterEscape = await layers();
    if (afterEscape.length) throw Error('关闭面板后仍有历史层');

    // 旧标签页会在更新后才首次拉取弹窗脚本。按旧的同步调用顺序挂载，检查导出与历史交接。
    await tab.goto(url.origin + '/?c=community');
    await mine.waitFor();
    await tab.evaluate(async () => {
      const legacy = await import('/assets/community/my-submissions.js');
      const { ensureDialogs } = await import('/assets/app/community-actions.js');
      const { submit } = await ensureDialogs();
      if (legacy.COMMUNITY_SUBMISSIONS_KEY !== 'fadian-community-submissions-v1') throw Error('旧表单丢失投稿记录键');
      legacy.initMySubmissions({
        getEntries: () => [],
        openSubmit: trigger => submit.openSubmitDialog(trigger, { historyMode: 'replace' }),
      });
      legacy.renderMySubmissions();
      legacy.openMySubmissions();
    });
    await sheet.locator('.msb-head [data-ms-new-submit]').click();
    await form.waitFor();
    const legacyLayers = await layers();
    if (await sheet.count() || legacyLayers.join() !== 'submitMask') throw Error('旧标签页无法切换到投稿表单');
    if (errors.length) throw Error(errors.join(' / '));
    return { initial, composer, my, direct, fromList, fromMine, afterEscape, legacyLayers };
  } finally { await context.close(); }
}
