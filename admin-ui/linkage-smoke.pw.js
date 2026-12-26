// 只在全新的 --feedback --nsfw-zone 演示库执行，检查固定演示稿、固定反馈和两期征集。
// 所有写请求都限定到当前回环地址和合成样本；退出本机预览后数据随进程清空。
async page => {
  const { origin, hostname, pathname, protocol } = new URL(page.url());
  if (hostname !== '127.0.0.1' || protocol !== 'http:' || pathname !== '/admin') throw Error('请先打开本机演示后台');
  const context = await page.context().browser().newContext({ viewport: { width: 1366, height: 850 }, reducedMotion: 'reduce' });
  const tab = await context.newPage();
  tab.setDefaultTimeout(6500);
  const errors = [], writes = [];
  tab.on('pageerror', error => errors.push(error.message));
  const check = (value, message) => { if (!value) throw Error(message); };
  const one = selector => tab.locator(selector);
  const button = name => tab.getByRole('button', { name, exact: true });
  const failed = one('#saveBox .failed');
  const idle = () => one('#saveBox .save-pill').waitFor({ state: 'hidden' });
  const get = async path => {
    const headers = path.startsWith('/api/admin/') ? { authorization: 'Bearer community-demo' } : {};
    const res = await context.request.get(origin + path, { headers, maxRedirects: 0 });
    check(res.ok(), '没有读到本机演示数据 ' + path);
    return res.json();
  };
  const a = 'c0de0002-0000-4000-8000-000000000004';
  const b = 'c0de0002-0000-4000-8000-000000000003';
  const f = 'c0de0004-0000-4000-8000-000000000001';
  const submission = async id => (await get('/api/admin/v2/submission?id=' + id)).item;
  const publicItem = async () => (await get('/api/community')).entries.find(item => item.id === a);
  const savedFeedback = async () => (await get('/api/admin/feedback?id=' + f)).item;
  const topic = async () => (await get('/api/admin/v2/topic')).topic;
  const failure = route => route.fulfill({ status: 503, json: { ok: false, error: '演示写入失败' } });
  const retry = async () => { await failed.click(); await button('重试').click(); await idle(); };
  let approvals = 0, replies = 0;
  try {
    check((await get('/api/community')).features?.nsfwZone, '请启用 --nsfw-zone');
    const draft = await submission(a), image = await submission(b);
    check(draft.title === '换装立绘 · 三视图' && draft.status === 'pending' && !draft.nsfw && draft.reviewVersion
      && image.images[0].params?.verified === false && image.images[0].origKey && !(await savedFeedback()).adminReply
      && !(await topic()).title, '需要全新的 --feedback --nsfw-zone 演示库');
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() === 'GET') return route.continue();
      const name = url.pathname, body = req.postDataJSON();
      writes.push({ name, body });
      if (name === '/api/admin/v2/submissions/params' && body.id === b && body.origKey === image.images[0].origKey
        && body.expectedReviewVersion === image.reviewVersion && body.params?.verified) return route.continue();
      if (name === '/api/admin/v2/submissions/approve' && body.id === a && body.edits?.nsfw === true
        && body.edits.title === '审核改题' && body.expectedReviewVersion === draft.reviewVersion) {
        if (++approvals === 1) return failure(route);
        if (approvals === 2) {
          check((await route.fetch()).ok(), '合成稿重试未落库');
          return route.fulfill({ status: 200, contentType: 'application/json', body: '' });
        }
      }
      if (name === '/api/admin/v2/topic' && typeof body.revision === 'string') {
        if (body.title === '') return failure(route);
        if (['合成第一期', '合成第二期'].includes(body.title)) return route.continue();
      }
      if (name === '/api/admin/feedback-decide' && body.id === f && !body.publicVisible && body.adminReply === '核对空回执') {
        if (++replies === 1) return route.fulfill({ status: 200, contentType: 'application/json', body: '' });
        if (replies === 2) {
          check((await route.fetch()).ok(), '合成反馈重试未落库');
          return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":' });
        }
      }
      errors.push('非预期请求 ' + name);
      return route.abort();
    });
    await tab.goto(origin + '/admin#review');
    await one('#loginToken').fill('community-demo');
    await button('进入后台').click();
    await one('.tile').first().waitFor();

    // 先用无文本 PNG 触发解码失败，再读回演示库自带的文本参数原图。
    await tab.evaluate(key => {
      const fetch = window.fetch, decode = window.createImageBitmap;
      window.restoreDecode = () => { window.fetch = fetch; window.createImageBitmap = decode; };
      window.fetch = async (input, options) => {
        if (!String(input).includes('asset?key=' + encodeURIComponent(key))) return fetch(input, options);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        return new Response(await new Promise(resolve => canvas.toBlob(resolve)));
      };
      window.createImageBitmap = async () => { window.decodeFailed = true; throw Error('演示解码失败'); };
    }, image.images[0].origKey);
    await one('.tile[data-open="' + b + '"]').click();
    await tab.waitForFunction(() => window.decodeFailed === true);
    await one('.focus .params').getByText('待复检', { exact: true }).waitFor();
    check(writes.length === 0 && (await submission(b)).images[0].params.verified === false, '解码失败不应清除标注');
    await tab.evaluate(() => window.restoreDecode());
    await one('[data-mode="grid"]').click();
    const params = tab.waitForResponse(res => res.url().endsWith('/submissions/params'));
    await one('.tile[data-open="' + b + '"]').click();
    check((await params).ok(), '参数复检没有提交');
    await idle();
    check((await submission(b)).images[0].params.verified, '原图参数未验证');
    await one('[data-mode="grid"]').click();

    await one('.tile[data-open="' + a + '"]').click();
    await one('.focus [data-act="edit"]').click();
    await one('[data-draft="title"]').fill('审核改题');
    await one('[data-draft="nsfw"]').check();
    await one('[data-dact="approve"]').click();
    await failed.waitFor();
    check((await submission(a)).status === 'pending' && !await publicItem(), '修改失败却已经公开');
    await retry();
    const published = await publicItem();
    check(approvals === 2 && published?.nsfw && published.title === '审核改题', '公开列表分区或标题不符');

    await one('[data-nav="plaza"]').click();
    const saveTopic = async title => {
      await one('[data-act="topic"]').click();
      await one('#topicForm [name="title"]').fill(title);
      await one('#topicForm [name="tag"]').fill(title);
      await button('保存').click();
      await idle();
      check((await topic()).title === title, '话题没有保存');
    };
    await saveTopic('合成第一期');
    await one('[data-act="topic"]').click();
    await one('[data-act="topic-clear"]').click();
    await button('确认关闭').click();
    await failed.waitFor();
    await saveTopic('合成第二期');
    check(!await failed.count() && (await topic()).title === '合成第二期', '旧关闭任务仍可重试');

    await one('[data-nav="feedback"]').click();
    await tab.getByRole('button', { name: /按最近使用排序/ }).click();
    await one('#fbReply').fill('核对空回执');
    await button('保存').click();
    await failed.waitFor();
    const blocked = await tab.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    check(blocked && await one('#fbReply').inputValue() === '核对空回执' && !(await savedFeedback()).adminReply, '未写入却显示成功或未拦离页');
    await retry();
    check(replies === 2 && (await savedFeedback()).adminReply === '核对空回执', '反馈回读失败或重复提交');
    await tab.reload();
    await tab.getByRole('button', { name: /按最近使用排序/ }).click();
    check(await one('#fbReply').inputValue() === '核对空回执', '刷新后回复丢失');
    check(!errors.length, errors.join('\n'));
    return { approvalAttempts: approvals, replyAttempts: replies, title: published.title, nsfw: published.nsfw,
      topic: (await topic()).title, decodeFailurePreserved: true, beforeunloadBlocked: blocked };
  } finally {
    await context.close();
  }
}
