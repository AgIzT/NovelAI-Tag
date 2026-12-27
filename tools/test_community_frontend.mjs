// 社区绘集与管理端前端中危修复回归：node tools/test_community_frontend.mjs
import assert from 'node:assert/strict';
import { createImageQueue } from '../site/assets/community/compose-files.js';
import { SUBMISSION_LIMITS } from '../site/assets/community/submission-limits.js';
import { emptyDraft } from '../submissions-ui/src/composer/draft.js';

// 线上先区分真实空广场和损坏的成功响应，恢复后应重新读实时列表。
{
  const { createCommunitySource } = await import('../site/assets/app/community-codex.js');
  let payload = { entries: [] };
  const source = createCommunitySource({ fetcher: async () => ({ ok: true, json: async () => payload }) });
  assert.deepEqual((await source.load()).entries, []);
  payload = {};
  await assert.rejects(source.load({ force: true }), /数据格式无效/);
  assert.equal(source.peek(), null);
  payload = { entries: [{ id: 'recovered', title: '恢复后过审的稿件' }] };
  assert.equal((await source.load()).entries[0].id, 'recovered');
}

// 拖放和选图共用同一队列。首批读取时第二批不能插队，大图拒绝后继续收图。
{
  const started = [];
  const p = { ...emptyDraft('整图分享'), parsing: 0, generation: 1 };
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const addFiles = createImageQueue(p, async file => {
    started.push(file.name);
    if (file.name === '1.png') await firstGate;
    return { detected:null, blob:new Blob(['preview']) };
  });
  const makeFile = index => ({ name:`${index}.png`, type:'image/png', size:1 });
  const limit = SUBMISSION_LIMITS.imageCount;
  const large = { ...makeFile('big'), size:SUBMISSION_LIMITS.origBytes + 1 };
  const first = addFiles([makeFile(1), large, makeFile(2)]);
  await Promise.resolve();
  assert.deepEqual(started, ['1.png']);
  releaseFirst();
  await first;
  assert.match(p.error, /big\.png.*50 MB/, '同一批后续图片成功不掩盖超限原因');
  const more = Array.from({length:limit - 2}, (_, i) => makeFile(i+3));
  const second = addFiles(more);
  const third = addFiles([makeFile(limit+1)]);
  assert.equal(p.parsing, 2);
  await Promise.all([second, third]);
  assert.deepEqual(started, Array.from({length:limit}, (_,i) => (i+1)+'.png'));
  assert.equal(p.files.length, limit);
  assert.equal(p.parsing, 0);
  assert.equal(p.error, '图片最多 ' + limit + ' 张');
  await addFiles([large]);
  assert.equal(p.error, '图片最多 ' + limit + ' 张', '已满时先说已满');
  for (const item of p.files) URL.revokeObjectURL(item.url);
}

// 管理口令仅保留在当前浏览器会话；加载和退出都清掉旧版 localStorage 残留。
{
  const sessionDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const localDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const session = new Map();
  const local = new Map([['strings-admin-token', 'legacy-secret']]);
  const localMethods = [];
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: key => session.get(key) ?? null,
      setItem: (key, value) => session.set(key, String(value)),
      removeItem: key => session.delete(key),
    },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => { localMethods.push('getItem'); return local.get(key) ?? null; },
      setItem: (key, value) => { localMethods.push('setItem'); local.set(key, String(value)); },
      removeItem: key => { localMethods.push('removeItem'); local.delete(key); },
    },
  });
  try {
    const adminApi = await import(new URL('../site/assets/admin/api.js?legacy-token-cleanup', import.meta.url));
    assert.equal(local.has('strings-admin-token'), false, '模块初始化必须删除旧版永久口令');
    adminApi.setToken('session-secret');
    assert.equal(adminApi.token(), 'session-secret', '同一会话刷新后应能继续读取口令');

    local.set('strings-admin-token', 'legacy-secret-again');
    adminApi.clearToken();
    assert.equal(adminApi.token(), '');
    assert.equal(local.has('strings-admin-token'), false, '退出必须兜底删除再次出现的旧版永久口令');
    assert.deepEqual([...new Set(localMethods)], ['removeItem'], '管理口令流程只能删除、不得读写 localStorage');

    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: () => { throw new Error('session storage denied'); },
        setItem: () => { throw new Error('session storage denied'); },
        removeItem: () => { throw new Error('session storage denied'); },
      },
    });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => { throw new Error('local storage denied'); },
    });
    const deniedApi = await import(new URL('../site/assets/admin/api.js?storage-denied', import.meta.url));
    assert.equal(deniedApi.token(), '', '存储受限时应按未登录处理');
    assert.doesNotThrow(() => deniedApi.setToken('ignored'));
    assert.doesNotThrow(() => deniedApi.clearToken());
  } finally {
    if (sessionDescriptor) Object.defineProperty(globalThis, 'sessionStorage', sessionDescriptor);
    else delete globalThis.sessionStorage;
    if (localDescriptor) Object.defineProperty(globalThis, 'localStorage', localDescriptor);
    else delete globalThis.localStorage;
  }
}

// 广场默认「最新公开」轻量同作者打散：连续最多 2 篇、随后至少隔 3 篇其他作品插回，匿名不归同一作者，筛选/搜索/切排序一律保持原序。
{
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevLoc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const classList = { toggle() {}, contains: () => false, add() {}, remove() {} };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      baseURI: 'https://example.com/',
      activeElement: null,
      body: { classList },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
  });
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: new URL('https://example.com/?c=community'),
  });
  try {
    const { state } = await import('../site/assets/app/state.js');
    const {
      interleaveLatestByAuthor,
      filterCommunityEntries,
      communitySelection,
      applyCommunityRouteState,
    } = await import('../site/assets/app/community-hub.js');

    const item = (id, authorUid, firstPublishedAt, extra = {}) => ({
      id,
      title: id,
      authorUid,
      author: authorUid ? `作者${authorUid}` : (extra.author || ''),
      firstPublishedAt,
      createdAt: firstPublishedAt,
      likeCount: extra.likeCount ?? 0,
      path: [extra.category || '整图分享'],
      communityTags: extra.tags || [],
      images: [{ file: `/r2/${id}.jpg`, params: extra.verified ? { verified: true } : null }],
      nsfw: false,
      ...extra,
    });

    // 1) 单作者 6 连发 + 6 篇其他作者（故意打乱 id 字典序以验证按 firstPublishedAt 倒序）：前 2 篇留在最前，其余隔 3 篇逐篇插回，零丢稿。
    const burst = [
      item('z-a1', 1001, 200), item('y-a2', 1001, 199), item('x-a3', 1001, 198),
      item('w-a4', 1001, 197), item('v-a5', 1001, 196), item('u-a6', 1001, 195),
      item('b1', 1002, 194), item('c1', 1003, 193), item('d1', 1004, 192),
      item('e1', 1005, 191), item('f1', 1006, 190), item('g1', 1007, 189),
    ];
    const spread = interleaveLatestByAuthor(burst);
    assert.deepEqual(
      spread.map(entry => entry.id),
      ['z-a1', 'y-a2', 'b1', 'c1', 'd1', 'x-a3', 'e1', 'f1', 'g1', 'w-a4', 'v-a5', 'u-a6'],
    );
    assert.deepEqual(spread.map(e => e.id).sort(), burst.map(e => e.id).sort(), '打散不得丢稿或重复');

    // 2) 双作者同时连发：互相错开且各自内部时间序严格保留。
    const dualBurst = [
      item('a1', 1001, 300), item('a2', 1001, 299), item('a3', 1001, 298), item('a4', 1001, 297),
      item('b1', 1002, 296), item('b2', 1002, 295), item('b3', 1002, 294), item('b4', 1002, 293),
      item('c1', 1003, 292), item('d1', 1004, 291), item('e1', 1005, 290), item('f1', 1006, 289),
    ];
    const dualOut = interleaveLatestByAuthor(dualBurst).map(e => e.id);
    // a3(5) 后隔 d1(6)、b3(7)、e1(8) 满 3 篇，a4 落 9；b3(7) 后隔 e1(8)、a4(9)、f1(10) 满 3 篇，b4 落 11。
    assert.deepEqual(dualOut, ['a1', 'a2', 'b1', 'b2', 'c1', 'a3', 'd1', 'b3', 'e1', 'a4', 'f1', 'b4']);

    // 3) 无署名匿名投稿（authorUid=null, author=''）互不当作同作者，不被打散。
    const anonRun = [
      item('n1', null, 105), item('n2', null, 104), item('n3', null, 103), item('n4', null, 102),
      item('b1', 1002, 101),
    ];
    assert.deepEqual(interleaveLatestByAuthor(anonRun).map(e => e.id), ['n1', 'n2', 'n3', 'n4', 'b1']);

    // 4) 全是同一作者时自然按原时间序兜底，不抛错也不乱序。
    const soloOnly = [item('s1', 1001, 50), item('s2', 1001, 49), item('s3', 1001, 48), item('s4', 1001, 47)];
    assert.deepEqual(interleaveLatestByAuthor(soloOnly).map(e => e.id), ['s1', 's2', 's3', 's4']);

    // 5) filterCommunityEntries 门控：默认最新流打散；开启搜索、分类、作者、排序均恢复严格原序。
    const savedCodex = state.codex;
    const savedPath = state.activePath;
    state.codex = { id: 'community', entries: burst, communityFeatures: {} };
    state.activePath = [];
    try {
      applyCommunityRouteState({ hubSort: 'latest' });
      assert.deepEqual(
        filterCommunityEntries(burst, 'community').map(e => e.id),
        ['z-a1', 'y-a2', 'b1', 'c1', 'd1', 'x-a3', 'e1', 'f1', 'g1', 'w-a4', 'v-a5', 'u-a6'],
        '默认未筛选最新流应启用轻量打散',
      );
      assert.deepEqual(
        filterCommunityEntries(burst, 'community', { hasActiveSearch: true }).map(e => e.id),
        burst.map(e => e.id),
        '激活搜索时应保留严格时间序',
      );
      // 先取本轮的条件，随后即使路由和作者已变化，重算同一批候选仍应得到原来的顺序和范围。
      const latest = communitySelection();
      applyCommunityRouteState({ hubSort: 'latest', hubAuthor: 'uid:1001' });
      assert.deepEqual(latest.order(latest.scope(burst)).map(e => e.id),
        ['z-a1', 'y-a2', 'b1', 'c1', 'd1', 'x-a3', 'e1', 'f1', 'g1', 'w-a4', 'v-a5', 'u-a6']);
      const author = communitySelection();
      applyCommunityRouteState({ hubSort: 'likes' });
      assert.deepEqual(author.scope(burst).map(e => e.id), ['z-a1', 'y-a2', 'x-a3', 'w-a4', 'v-a5', 'u-a6']);
      applyCommunityRouteState({ hubSort: 'latest', hubCategory: '整图分享' });
      assert.deepEqual(
        filterCommunityEntries(burst, 'community').map(e => e.id),
        burst.map(e => e.id),
        '筛选分类时应保留严格时间序',
      );
      applyCommunityRouteState({ hubSort: 'latest', hubAuthor: 'uid:1001' });
      assert.deepEqual(
        filterCommunityEntries(burst, 'community').map(e => e.id),
        ['z-a1', 'y-a2', 'x-a3', 'w-a4', 'v-a5', 'u-a6'],
        '点进作者主页时应保留该作者严格时间序',
      );
      applyCommunityRouteState({ hubSort: 'likes' });
      const liked = burst.map((e, i) => ({ ...e, likeCount: 100 - i }));
      assert.deepEqual(
        filterCommunityEntries(liked, 'community').map(e => e.id),
        liked.map(e => e.id),
        '按最多喜欢排序时不得打散',
      );
      // 6) 模型筛选：一篇里任一张对得上就算；model=local 是全部本地模型。
      const mixed = [
        item('m1', 1001, 9, { model: 'NAI v5' }),
        item('m2', 1002, 8, { model: 'Anima', images: [{ model: 'Anima' }, { model: 'Krea2' }] }),
        item('m3', 1003, 7, { model: '本地模型' }), item('m4', 1004, 6),
      ];
      const byModel = value => {
        applyCommunityRouteState({ hubModel: value });
        return filterCommunityEntries(mixed, 'community').map(e => e.id);
      };
      assert.deepEqual(byModel('NAI v5'), ['m1']);
      assert.deepEqual(byModel('Krea2'), ['m2']);
      assert.deepEqual(byModel('本地模型'), ['m3']);
      assert.deepEqual(byModel('local'), ['m2', 'm3']);

      // 7) 收到的返图按篇去重。旧排序回到最新公开，同串不占卡片高度。
      const related = [
        item('a', 1001, 1, { communityId: 'a', tags: 'red hair' }),
        item('b', 1001, 2, { communityId: 'b', tags: 'blue eyes' }),
        item('c', 1002, 3, { communityId: 'c', returnSourceIds: ['a', 'b'], tags: 'sky' }),
        item('d', 1003, 4, { communityId: 'd', returnSourceIds: ['a'], tags: 'red hair', negative: 'sky' }),
        item('e', 1004, 5, { communityId: 'e', images: [{ rawTag: 'red hair' }, { rawTag: 'blue eyes' }] }),
      ];
      state.codex.entries = related;
      const relatedIds = route => {
        applyCommunityRouteState(route);
        return filterCommunityEntries(related, 'community').map(e => e.id);
      };
      const latestRelated = relatedIds({ hubSort: 'latest' });
      assert.deepEqual(relatedIds({ hubSort: 'returns' }), latestRelated);
      assert.deepEqual(relatedIds({ hubSort: 'peers', hubPeer: 'a' }), latestRelated);
      assert.deepEqual(relatedIds({ hubSort: 'peers', hubPeer: 'missing' }), latestRelated);
      assert.deepEqual(relatedIds({ hubAuthor: 'uid:1001', hubReceived: true }), ['d', 'c']);
      const { communityLinksHeight } = await import('../site/assets/app/community-links.js');
      assert.equal(communityLinksHeight(related[4]), 0);
      assert.equal(communityLinksHeight(related[0]), 30);
      assert.equal(communityLinksHeight(related[2]), 30);
      applyCommunityRouteState({ hubSort: 'latest' });
    } finally {
      state.codex = savedCodex;
      state.activePath = savedPath;
    }
  } finally {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
    else delete globalThis.document;
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
    else delete globalThis.window;
    if (prevLoc) Object.defineProperty(globalThis, 'location', prevLoc);
    else delete globalThis.location;
  }
}

console.log('community/admin frontend regressions: PASS');
