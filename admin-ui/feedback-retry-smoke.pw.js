// 本机 --feedback 内存库。核对保存队列、真实的反馈更新接口和匿名公开列表。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('请先打开本机后台预览');
  const results = [];
  const check = (ok, message) => { if (!ok) throw Error(message); };
  for (const mobile of [false, true]) {
    const context = await page.context().browser().newContext({
      isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
      viewport: mobile ? { width: 375, height: 812 } : { width: 1366, height: 860 },
    });
    const errors = [], requests = [];
    const name = '本机重试验证 ' + Date.now();
    const open = async () => {
      const tab = await context.newPage();
      tab.setDefaultTimeout(6000);
      tab.on('pageerror', e => errors.push(e.message));
      const hit = node => mobile ? node.first().tap() : node.first().click();
      const press = text => hit(tab.getByRole('button', { name: text, exact: true }));
      const field = tab.locator('#fbReply'), visible = tab.locator('#fbPublic');
      const fail = () => tab.route('**/api/admin/feedback-decide', route => route.abort('internetdisconnected'), { times: 1 });
      const type = async (value, show) => { await field.fill(value); await visible.setChecked(show); };
      const response = () => tab.waitForResponse(r => r.url().endsWith('/api/admin/feedback-decide'));
      const save = async (value, show) => {
        await type(value, show);
        const pending = response();
        await press('保存');
        const res = await pending;
        check(res.ok(), '保存被拒绝 ' + res.status());
        await tab.locator('.save-pill').waitFor({ state: 'hidden' });
        return (await res.json()).item;
      };
      const login = async () => {
        await tab.goto(url.origin + '/admin#feedback');
        await tab.locator('#loginToken').fill('community-demo');
        await press('进入后台');
        await hit(tab.getByRole('button', { name: new RegExp(name) }));
        await field.waitFor();
        tab.on('request', r => {
          if (r.url().endsWith('/api/admin/feedback-decide')) requests.push(r.postDataJSON());
        });
      };
      return { tab, hit, press, field, visible, fail, type, response, save, login };
    };
    try {
      const a = await open();
      await a.tab.goto(url.origin + '/?c=hub_demo');
      await a.hit(a.tab.locator('#moreBtn'));
      await a.hit(a.tab.locator('#globalReportBtn'));
      await a.tab.locator('#feedbackDesc').fill(name);
      await a.hit(a.tab.locator('#feedbackSubmit'));
      await a.tab.locator('#feedbackStatus.success').waitFor();
      await a.login();
      const publicEntry = () => a.tab.evaluate(async name => {
        const data = await (await fetch('/api/feedback-public', { cache: 'no-store' })).json();
        return data.items.find(item => item.description === name) || null;
      }, name);
      await a.fail();
      await a.type('A 公开', true);
      await a.press('保存');
      await a.tab.locator('.save-pill.failed').waitFor();
      const b = await a.save('B 私密', false);
      check(!b.publicVisible && !await publicEntry(), '新回复未撤回旧的公开状态');
      check(requests.length === 2 && !await a.tab.locator('.save-row').count(), '旧任务仍可重试');
      check(await a.field.inputValue() === b.adminReply && !await a.visible.isChecked(), '勾选与回执不一致');

      const other = await open();
      await other.login();
      await other.fail();
      await other.type('C 旧公开草稿', true);
      await other.press('保存');
      await other.tab.locator('.save-pill.failed').waitFor();
      const d = await a.save('D 另一页私密', false);
      check(b.editVersion !== d.editVersion, '同组保存没有更新版本');
      await other.press('1 项未保存');
      const pending = other.response();
      await other.press('重试');
      check((await pending).status() === 409, '跨页旧回复没有被拦截');
      await other.press('1 项未保存');
      const compare = await other.tab.locator('.save-row').innerText();
      check(compare.includes('C 旧公开草稿') && compare.includes('D 另一页私密'), '冲突时没有保留两份回复');
      check(!await publicEntry(), '旧回复重新出现在公开列表');
      await other.press('保留服务器版本');
      check(await other.field.inputValue() === d.adminReply && !await other.visible.isChecked(), '保留服务器版本后仍展示旧草稿');

      // 未被替代的失败仍可重试，重试使用相同的回复、可见性和版本。
      await other.fail();
      await other.type('E 确认公开', true);
      await other.press('保存');
      await other.press('1 项未保存');
      const retry = other.response();
      await other.press('重试');
      check((await retry).ok(), '未被替代的操作重试失败');
      await other.tab.locator('.save-pill').waitFor({ state: 'hidden' });
      check(JSON.stringify(requests.at(-1)) === JSON.stringify(requests.at(-2)), '重试请求被改写');
      check((await publicEntry())?.adminReply === 'E 确认公开', '公开列表缺少新回复');
      // 另一种冲突选择必须经过显式确认，用刚核对过的版本覆盖。
      await a.type('F 收回公开', false);
      await a.press('保存');
      await a.press('1 项未保存');
      const overwrite = a.response();
      await a.press('用草稿覆盖');
      check((await overwrite).ok(), '确认新版本后仍不能保存');
      await a.tab.locator('.save-pill').waitFor({ state: 'hidden' });
      check(!await publicEntry() && !await a.visible.isChecked(), '用户选择覆盖后公开状态有误');
      // 同时失败两条，替换其中一条不能连另一条的草稿也删掉。
      await a.fail();
      await a.type('G 旧回复', true);
      await a.press('保存');
      await a.tab.locator('.save-pill.failed').waitFor();
      await a.hit(a.tab.getByRole('button', { name: /按最近使用排序/ }));
      await a.fail();
      await a.type('H 独立记录', false);
      await a.press('保存');
      await a.tab.getByRole('button', { name: '2 项未保存' }).waitFor();
      await a.hit(a.tab.getByRole('button', { name: new RegExp(name) }));
      await a.type('I 只替换本条', false);
      const latest = a.response();
      await a.press('保存');
      check((await latest).ok(), '替换失败草稿未保存');
      await a.press('1 项未保存');
      const independent = a.response();
      await a.press('重试');
      check((await independent).ok(), '另一条记录无法独立重试');
      await a.tab.locator('.save-pill').waitFor({ state: 'hidden' });
      check(requests.at(-1).adminReply === 'H 独立记录' && requests.at(-1).id !== requests.at(-2).id,
        '新保存影响了不同记录的重试');
      check(!await publicEntry(), '被替代的公开回复不应复活');
      check(!errors.length, errors.join(' / '));
      results.push({ mobile, writes: requests.map(item => item.adminReply), staleRejected: true });
    } finally { await context.close(); }
  }
  return results;
}
