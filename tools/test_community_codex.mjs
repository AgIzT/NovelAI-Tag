// 仅内存夹具：集中适配、访问门控、动态缓存、虚拟视图和同图深链。
import assert from 'node:assert/strict';
import { buildHubFacets } from '../site/assets/community/hub-facets.js';
import { adaptCommunityCodex, communityAuthorKey, COMMUNITY_FULL_REFRESH_MS, COMMUNITY_META, COMMUNITY_META_POLL_MS, COMMUNITY_REFRESH_MS, COMMUNITY_VISIBLE_COOLDOWN_MS, createCommunitySource, withCommunityCodex } from '../site/assets/app/community-codex.js';
import { replaceCommunityEntries } from '../site/assets/app/community-refresh.js';
import { normalizeCodex, onCommunityAliasesChange, syncCommunityAliases } from '../site/assets/app/data.js';
import { isEntryAccessBlocked } from '../site/assets/app/access.js';
import { positiveBlockingFields } from '../site/assets/app/content-blocking-core.js';
import { state } from '../site/assets/app/state.js';
import { STRINGS_R2_BASE } from '../site/assets/community/constants.js';
import { searchableText, parseSearchQuery, matchSearchPlan } from '../site/assets/app/search.js';
import { atlasUrlForRoute, readUrlState, openEntryDeepLink, setRouterActions, resolveDeepLinkEntry } from '../site/assets/app/router.js';

globalThis.document = { baseURI: 'https://example.com/', addEventListener() {}, querySelector: () => null,
  querySelectorAll: () => [], body: { classList: { contains: () => false, toggle() {} } } };
globalThis.location = new URL('https://example.com/');
globalThis.window = { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
const { lightboxImagePrompts } = await import('../site/assets/app/lightbox.js');
const { combinedPrompt, entryPromptText } = await import('../site/assets/app/copy.js');
const post = { id: 'post-1', title: '雨后街景', prompt: 'rain, street', negative: 'lowres', comment: '说明原文', submitter: '投稿者甲', tags: ['雨夜'], category: ['场景'], images: [
  { file: '/r2/community/one.jpg', original: '/r2/community/one.png', width: 800, height: 1200 },
  { file: '/r2/community/two.jpg', width: 1200, height: 800 },
] };
const raw = { features: { likes: true }, revision: 'rev-1', entries: [post,
  { ...post, id: 'adult', nsfw: true },
  { ...post, id: 'legacy-adult', images: [{ file: '/r2/legacy.jpg', label: 'nsfw' }] },
  { ...post, id: 'gated', rating: 'r18g' },
  { ...post, id: 'pending', status: 'pending' },
] };
const codex = normalizeCodex(adaptCommunityCodex(raw), COMMUNITY_META);
assert.equal(codex.type, 'pack');
assert.equal(codex.entries.length, 4);
const entry = codex.entries[0];
{
  const { applyCommunityRouteState, filterCommunityEntries } = await import('../site/assets/app/community-hub.js');
  const book = adaptCommunityCodex({ entries: [post, { ...post, id: 'trial', returnOnly: true, matchedStyle: true,
    refEntry: { codexId: 'artist_nai5_personal', entryId: 'example' } }] });
  const trial = book.entries[1];
  assert.equal(trial.matchedStyle, true);
  assert.equal(resolveDeepLinkEntry(book, 'trial'), trial);
  for (const hubSort of ['latest', 'random', 'likes', 'featured']) {
    applyCommunityRouteState({ hubSort });
    assert.equal(filterCommunityEntries(book.entries, 'community').includes(trial), false);
  }
  applyCommunityRouteState({ hubAuthor: communityAuthorKey(trial) });
  assert.equal(filterCommunityEntries(book.entries, 'community').includes(trial), true);
  applyCommunityRouteState({});
  const view = name => replaceCommunityEntries({ view: name, entries: [] }, book);
  assert.deepEqual(view('site-search').entries.map(row => row.id), [post.id]);
  assert.deepEqual(view('favorites').entries.map(row => row.id), [post.id, trial.id]);
}
assert.equal(entry.id, post.id);
assert.equal(entry.tags, post.prompt);
assert.equal(entry.note, post.comment);
assert.equal(entry.author, post.submitter);
assert.equal(entry.authorUid, null);
assert.equal(entry.authorAvatar, null);
assert.equal(communityAuthorKey(entry), 'legacy:投稿者甲');
assert.equal(communityAuthorKey({ author: '', authorUid: null }), '');
{
  const uuid = '12345678-1234-4234-8234-1234567890ab';
  const [acct, presetAcct, badAvatarAcct] = adaptCommunityCodex({
    entries: [
      { ...post, id: 'acct-1', authorUid: 1042, submitter: '用户 #1042', authorAvatar: { kind: 'image', src: `/api/community-avatar/1042?v=${uuid}` } },
      { ...post, id: 'acct-2', authorUid: 1043, submitter: '撞名', authorAvatar: { kind: 'preset', preset: 'aurora' } },
      { ...post, id: 'acct-3', authorUid: 1044, submitter: '撞名', authorAvatar: { kind: 'image', src: 'data:image/webp;base64,QUJD' } },
    ],
  }, { baseURI: 'https://example.com/' }).entries;
  assert.equal(acct.authorUid, 1042);
  assert.equal(communityAuthorKey(acct), 'uid:1042');
  assert.deepEqual(acct.authorAvatar, { kind: 'image', src: `https://example.com/api/community-avatar/1042?v=${uuid}` });
  assert.deepEqual(presetAcct.authorAvatar, { kind: 'preset', preset: 'aurora' });
  assert.equal(badAvatarAcct.authorAvatar, null, '公开条目必须拒收非公开头像来源');
  assert.notEqual(communityAuthorKey(presetAcct), communityAuthorKey(badAvatarAcct), '同名不同账号按 UID 隔离');
}
assert.equal(entry.images.length, 2);
assert.equal(entry.images[0]._hasOriginal, true);
assert.equal(entry.images[1]._hasOriginal, false);
assert.equal(entry.images[1].rawTag, undefined, '旧稿缺省与逐图显式空正向保持可区分');
assert.equal(entry.images[1].path, 'https://example.com/r2/community/two.jpg');
// 早期人工维护的媒体可只写文件名，或把相对原图名放在 original 字段。
const archived = { entries: [{ id: 'archived', images: ['作者/初稿 1.jpg',
  { file: '/r2/community/approved.jpg', original: '作者/原图.png' }], coverIndex: 1 }] };
for (const [baseURI, mediaRoot] of [
  ['http://127.0.0.1:8080/', 'http://127.0.0.1:8080'],
  ['https://example.com/', STRINGS_R2_BASE],
]) {
  const [item] = adaptCommunityCodex(archived, {baseURI}).entries;
  assert.equal(item.images[0].path, new URL('images/strings/作者/初稿 1.jpg', mediaRoot).href);
  assert.equal(item.original, new URL('images/strings/作者/原图.png', mediaRoot).href);
  assert.equal(item.image, new URL('/r2/community/approved.jpg', baseURI).href);
}
assert.equal(entry.communityFeatures.likes, true);
const secondAsCover = normalizeCodex(adaptCommunityCodex({ entries: [{
  ...post, coverIndex: 1, prompt: 'red cover', negative: 'cover negative', perImagePrompts: true,
  characterPrompts: [{ prompt: 'red character' }], authorUrl: 'https://artist.example/',
  images: [{ ...post.images[0], rawTag: 'blue image', negative: '', characterPrompts: [] }, post.images[1]],
}] }), COMMUNITY_META).entries[0];
assert.equal(secondAsCover.image, entry.images[1].path);
assert.equal(secondAsCover.coverIndex, 1);
assert.equal(secondAsCover.images[0].path, entry.images[0].path, '第二张设封面不改变旧分享序号');
assert.equal(secondAsCover.authorUrl, 'https://artist.example/');
const firstImage = lightboxImagePrompts(secondAsCover, secondAsCover.images, 0);
assert.equal(firstImage.tags, 'blue image');
assert.equal(firstImage.negative, '');
assert.deepEqual(firstImage.characterPrompts, []);
const coverImage = lightboxImagePrompts(secondAsCover, secondAsCover.images, 1);
assert.equal(coverImage.tags, 'red cover');
assert.equal(coverImage.negative, 'cover negative');
assert.equal(coverImage.characterPrompts[0].prompt, 'red character');
const reviewed = normalizeCodex(adaptCommunityCodex({ entries: [{
  ...post, coverIndex: 1, prompt: 'first reviewed', negative: 'first negative', characterPrompts: [{ prompt: 'first role' }],
  images: [
    post.images[0],
    { ...post.images[1], rawTag: 'second positive', negative: 'second negative', characterPrompts: [{ prompt: 'second role' }] },
    { file: '/r2/blank.jpg', rawTag: '', negative: '', characterPrompts: [] },
    { file: '/r2/partial.jpg', negative: '' },
  ],
}] }), COMMUNITY_META).entries[0];
const imageView = index => lightboxImagePrompts(reviewed, reviewed.images, index);
assert.deepEqual([0, 1, 2, 3].map(i => [imageView(i).tags, imageView(i).negative, imageView(i).characterPrompts.map(role => role.prompt)]), [
  ['first reviewed', 'first negative', ['first role']], ['second positive', 'second negative', ['second role']],
  ['', '', []], ['first reviewed', '', ['first role']],
]);
assert.equal(entryPromptText(reviewed), 'second positive\n\nchar1:\nsecond role', '卡片一键复制取新封面');
assert.equal(combinedPrompt(reviewed), combinedPrompt(imageView(1)), '卡片与灯箱复制全部一致');
assert.equal(combinedPrompt(imageView(0)), 'first reviewed\n\nchar1:\nfirst role\n\nNegative:\nfirst negative');
assert.ok(positiveBlockingFields(reviewed).includes('first reviewed'), '屏蔽仍能覆盖旧稿非封面的共用正向');
assert.ok(positiveBlockingFields(reviewed).includes('first role'));
const blankCover = normalizeCodex({ entries: [{ ...reviewed, coverIndex: 2 }] }, COMMUNITY_META).entries[0];
assert.equal(combinedPrompt(blankCover), '', '显式清空的图设为封面后，卡片不能复制其它图的词');
assert.equal(combinedPrompt(lightboxImagePrompts(blankCover, blankCover.images, 0)), combinedPrompt(imageView(0)));
const repeatedPath = normalizeCodex(adaptCommunityCodex({ entries: [{
  ...post, coverIndex: 1, images: [{ ...post.images[0], rawTag: 'old image' }, post.images[0]],
}] }), COMMUNITY_META).entries[0];
assert.equal(repeatedPath.images.length, 2, '历史重复图片仍保留原始编号及逐图参数');
assert.equal(repeatedPath.images[0].rawTag, 'old image');
const verifiedParams = { source: 'NovelAI', via: 'text', verified: true };
const sharedThumbnail = normalizeCodex(adaptCommunityCodex({ entries: [{
  ...post, images: [
    { ...post.images[0], params: verifiedParams },
    { file: post.images[0].file, original: 'https://example.com/r2/community/one.jpg', params: verifiedParams },
  ],
}] }), COMMUNITY_META).entries[0];
assert.deepEqual(sharedThumbnail.images.map(image => image._hasOriginal), [true, false]);
assert.deepEqual(sharedThumbnail.images.map(image => image.params), [verifiedParams, null]);
assert.ok(searchableText(entry).includes('投稿者甲'));
assert.ok(matchSearchPlan(entry, parseSearchQuery('雨夜')));
assert.ok(matchSearchPlan(entry, parseSearchQuery('说明原文')));
state.codexes = [COMMUNITY_META];
state.codex = codex;
state.allowNsfw = false; state.allowR18g = false;
assert.deepEqual(codex.entries.map(isEntryAccessBlocked), [false, true, true, true]);
state.allowNsfw = true;
assert.deepEqual(codex.entries.map(isEntryAccessBlocked), [false, false, false, true]);
state.allowR18g = true;
assert.deepEqual(codex.entries.map(isEntryAccessBlocked), [false, false, false, false]);
const books = [{ id: 'existing' }];
assert.equal(withCommunityCodex(books).filter(book => book.id === 'community').length, 1);
assert.equal(withCommunityCodex(withCommunityCodex(books)).length, 2);
assert.equal(withCommunityCodex(books, { localEdition: true }).length, 1);

let now = 1, count = 0, myLikesCalls = 0, fail = false, current = raw;
const source = createCommunitySource({ now: () => now, storage: null, fetcher: async (url, options) => {
  assert.equal(options.cache, 'no-store');
  if (url === 'https://example.com/api/community?view=my-likes') {
    myLikesCalls += 1;
    return { ok: true, json: async () => ({ available: true, hasActor: false, ids: [] }) };
  }
  count++;
  assert.equal(url, 'https://example.com/api/community?view=public');
  if (fail) throw new Error('offline');
  return { ok: true, json: async () => current };
} });
const [first, concurrent] = await Promise.all([source.load(), source.load()]);
assert.equal(first, concurrent); assert.equal(count, 1); assert.equal(myLikesCalls, 1);
await source.load(); assert.equal(count, 1);
let notifications = 0;
const stopWatching = source.subscribeContent(() => ++notifications);
await source.load({ force: true });
assert.equal(notifications, 0, '相同作品不会重复通知');
current = { ...raw, entries: [], revision: 'rev-2' };
await source.load({ force: true }); assert.equal(source.peek().entries.length, 0);
assert.equal(notifications, 1, '其它读取者也能获知撤回');
assert.equal(source.peek({ fresh: true }), source.peek());
assert.equal(myLikesCalls, 1, '已知无点赞 Cookie 的访客在未点赞前不再重复请求 my-likes');
now += COMMUNITY_REFRESH_MS + 1;
assert.equal(source.peek({ fresh: true }), null, '静态书上的最近浏览和屏蔽管理不可读取过期作品');
assert.equal(source.peek().entries.length, 0, '现有列表在切换期间仍可用于比对');
fail = true;
await assert.rejects(source.load(), /offline/);
assert.equal(source.peek(), null, '不能用旧 API、静态 strings 或示例回填下架内容');
assert.equal(notifications, 2, '失败清空旧快照也要通知');
stopWatching();
fail = false; current = raw;
assert.equal((await source.load()).entries.length, 4);

{
  const requests = [];
  const waitingSource = createCommunitySource({ storage: null, fetcher: (url) => {
    if (url.endsWith('?view=my-likes')) {
      return Promise.resolve({ ok: true, json: async () => ({ available: true, hasActor: false, ids: [] }) });
    }
    return new Promise((resolve, reject) => requests.push({ resolve, reject }));
  } });
  const respond = (index, submitter) => requests[index].resolve({ ok: true, json: async () => ({
    ...raw, entries: [{ ...post, submitter }],
  }) });
  const ticking = waitingSource.load();
  const abort = new AbortController();
  const canceled = assert.rejects(waitingSource.load({ afterCurrent: true, signal: abort.signal }), { name: 'AbortError' });
  const fresh = waitingSource.load({ afterCurrent: true });
  const another = waitingSource.load({ afterCurrent: true });
  abort.abort();
  await canceled;
  assert.equal(requests.length, 1, '读旧请求时先保留同一个在途请求');
  requests[0].reject(new Error('previous request failed'));
  await assert.rejects(ticking, /previous request failed/);
  assert.equal(requests.length, 2, '换书发起的旧请求即使失败也不能吞掉写入后的刷新');
  respond(1, '新署名');
  const [result, concurrent] = await Promise.all([fresh, another]);
  assert.equal(result.entries[0].author, '新署名');
  assert.equal(result, concurrent);
}

{
  const authors = [
    { author: 'Alice', authorUid: 1042 },
    { author: 'Alice', authorUid: 1043 },
    { author: 'Alice #1042', authorUid: 1044 },
    { author: 'Alice #1042 #1044', authorUid: 1045 },
    { author: 'Alice' },
    { author: 'Alice (历史)' },
  ];
  const { authors: options } = buildHubFacets(authors.map(e => ({ ...e, path: [] })), {
    models: () => [], names: () => [],
  });
  const labels = new Map(options.map(({ value, label, note }) => [value, [label, note].filter(Boolean).join(' ')]));
  assert.equal(labels.size, 6, '同名、包含 UID 的昵称与历史作者各有独立筛选键');
  assert.equal(new Set(labels.values()).size, 6, '后缀与其他原名碰撞时最终可见标签仍各自唯一');
  assert.equal(labels.get('uid:1042'), 'Alice #1042');
  assert.equal(labels.get('legacy:Alice'), 'Alice (历史)');
}

{
  const work = (models, tags, artist) => ({ models, communityTags: tags, artist, path: ['画风'] });
  const facets = buildHubFacets([
    work(['Anima', 'Anima', 'Krea2'], ['本期', '风景'], '甲'),
    work(['Anima'], ['同人二创', '风景'], '甲'),
    work(['Krea2'], ['本期'], '乙'),
  ], {
    models: entry => new Set(entry.models), names: entry => [entry.artist],
    modelFilterLabel: value => value, topic: '本期',
  });
  assert.equal(facets.categories.find(row => row.value === '画风').count, 3);
  assert.equal(facets.categories.find(row => row.value === '整图分享').count, 0);
  assert.deepEqual(facets.tags, ['同人二创', '风景'], '征集单列，普通标签优先显示预设');
  assert.deepEqual(facets.artists.map(item => item.value), ['甲', '乙']);
  assert.deepEqual(Object.fromEntries(facets.models.map(item => [item.value, item.note])),
    { local: '3', Anima: '2', Krea2: '2' }, '同一套图使用两个本地家族，合计仍只算一组');
}

{
  let reply;
  let myLikesReply = { available: true, hasActor: true, ids: [] };
  const waitingSource = createCommunitySource({ storage: null, fetcher: (url) => {
    if (url.endsWith('?view=my-likes')) {
      return Promise.resolve({ ok: true, json: async () => myLikesReply });
    }
    return new Promise(resolve => { reply = resolve; });
  } });
  const respond = (liked, likeCount) => reply({ ok: true, json: async () => ({
    ...raw, entries: [{ ...post, liked, likeCount }],
  }) });
  waitingSource.trackLikeUpdate({ communityId: post.id, liked: true, likeCount: 3 }, true);
  const stale = waitingSource.load();
  waitingSource.trackLikeUpdate({ communityId: post.id, liked: true, likeCount: 7 }, false);
  respond(false, 2);
  const [kept] = (await stale).entries;
  assert.equal(kept.liked, true);
  assert.equal(kept.likeCount, 7);
  myLikesReply = { available: true, hasActor: true, ids: [post.id] };
  const fresh = waitingSource.load({ force: true });
  respond(false, 11);
  assert.equal((await fresh).entries[0].likeCount, 11, '后续发起的列表读取更新喜欢数');
}

const other = { id: 'other', _srcCodexId: 'another' };
const view = { id: 'favorites', view: 'favorites', entries: [other, { id: 'gone', _srcCodexId: 'community' }] };
const replaced = replaceCommunityEntries(view, codex, { isFavorite: entry => entry.id === 'post-1' });
assert.equal(replaced.entries[0], other);
assert.equal(replaced.communityContentStamp, codex.communityContentStamp, '虚拟视图须传递去喜欢态的内容 stamp');
{
  const likedCodex = adaptCommunityCodex({
    ...raw,
    entries: raw.entries.map((item, i) => (i === 0 ? { ...item, liked: true, likeCount: 9 } : item)),
  });
  const editedCodex = adaptCommunityCodex({
    ...raw,
    entries: raw.entries.map((item, i) => (i === 0 ? { ...item, title: '改了标题' } : item)),
  });
  assert.notEqual(likedCodex.communityStamp, codex.communityStamp);
  assert.equal(likedCodex.communityContentStamp, codex.communityContentStamp, '仅喜欢数变化时内容 stamp 必须保持一致');
  assert.notEqual(editedCodex.communityContentStamp, codex.communityContentStamp, '内容变更时内容 stamp 必须变化');
}
assert.deepEqual(replaced.entries.map(entry => entry.id), ['other', 'post-1']);
assert.equal(replaced.entries[1]._srcCodexId, 'community');
assert.equal(replaced.entries[1].images[1]._hasOriginal, false);
assert.deepEqual(replaceCommunityEntries(view, { ...codex, entries: [] }).entries, [other]);

globalThis.location = new URL('https://example.com/share/community/post-1?image=2');
assert.equal(readUrlState().imageIndex, 1);
assert.equal(atlasUrlForRoute({ codex: 'community', entry: 'post-1', imageIndex: 1 }), '/share/community/post-1?image=2');
document.baseURI = 'https://example.com/sub/';
assert.equal(atlasUrlForRoute({ codex: 'community', entry: 'post-1', imageIndex: 1 }), '/sub/?c=community&entry=post-1&image=2');
state.list = []; state.nodes = new Map(); state.activePath = [];
let opened;
setRouterActions({ applyFilter() {}, renderTree() {}, openLightbox: (...args) => { opened = args; } });
assert.equal(openEntryDeepLink('post-1', { imageIndex: 1, consumeLayer: true }), 'post-1');
assert.deepEqual(state.activePath, [], '打开深链后仍能按署名浏览所有分类');
assert.equal(opened[1], 1); assert.equal(opened[3].consumeLayer, true);

const [derivedEntry] = adaptCommunityCodex({
  entries: [{ ...post, id: 'derived-1', images: [
    { file: '/r2/d1.jpg', original: '/r2/d1.png', params: { source: 'NovelAI', via: 'text', verified: true, derived: 'inpaint' } },
  ] }],
}, { baseURI: 'https://example.com/' }).entries;
assert.deepEqual(derivedEntry.images[0].params, { source: 'NovelAI', via: 'text', verified: true, derived: 'inpaint' });

// 轻量版本探测（checkMeta / readMeta）：未变化时跳过全量拉取，变化或到期才拉全量，故障时 fail-closed。
{
  assert.ok(COMMUNITY_META_POLL_MS >= 60_000 && COMMUNITY_FULL_REFRESH_MS >= 300_000 && COMMUNITY_VISIBLE_COOLDOWN_MS >= 30_000);
  let clock = 1000;
  let fullCalls = 0;
  let metaCalls = 0;
  let metaState = { available: true, metaStamp: 'stamp-1', revision: 'rev-1', nsfwZone: true };
  let fullState = { ...raw, revision: 'rev-1', metaStamp: 'stamp-1', features: { likes: true, nsfwZone: true } };
  let metaFail = false;
  let fullFail = false;
  const metaSource = createCommunitySource({
    now: () => clock,
    storage: null,
    fetcher: async (url) => {
      if (url.endsWith('?view=meta&topic=1')) {
        metaCalls += 1;
        return { ok: true, json: async () => ({ ...metaState, topic: { tag: '远山', title: '本期远山' } }) };
      }
      if (url.endsWith('?view=meta')) {
        metaCalls += 1;
        if (metaFail) throw new Error('meta offline');
        return { ok: true, json: async () => metaState };
      }
      if (url.endsWith('?view=my-likes')) {
        return { ok: true, json: async () => ({ available: true, hasActor: false, ids: [] }) };
      }
      fullCalls += 1;
      if (fullFail) throw new Error('full offline');
      return { ok: true, json: async () => fullState };
    },
  });

  // 投稿弹窗在未加载社区前只走 readMeta，不拉全量列表。
  const probed = await metaSource.readMeta();
  assert.equal(probed.nsfwZone, true);
  assert.equal(metaSource.peekNsfwZone(), true);
  assert.equal(metaSource.peekTopic().tag, '远山');
  assert.equal(metaCalls, 1);
  assert.equal(fullCalls, 0, 'readMeta 不得触发全量拉取');
  await metaSource.readMeta();
  assert.equal(metaCalls, 1, '冷却期内复用 meta 结果');

  // 首次全量加载后，checkMeta 仅调 ?view=meta；stamp 不变时不重拉全量。
  const snap1 = await metaSource.load();
  assert.equal(metaSource.peekTopic(), snap1.topic);
  assert.equal(fullCalls, 1);
  assert.equal(snap1.communityMetaStamp, 'stamp-1');
  clock += COMMUNITY_META_POLL_MS;
  const snap2 = await metaSource.load({ checkMeta: true });
  assert.equal(snap2, snap1);
  assert.equal(metaCalls, 2);
  assert.equal(fullCalls, 1, 'metaStamp 未变时不得重复拉取全量列表');

  // 审核/下架改变 metaStamp 后，checkMeta 立即触发全量刷新。
  metaState = { available: true, metaStamp: 'stamp-2', revision: 'rev-2', nsfwZone: false };
  fullState = { ...raw, entries: [], revision: 'rev-2', metaStamp: 'stamp-2', features: { likes: true, nsfwZone: false } };
  const snap3 = await metaSource.load({ checkMeta: true });
  assert.equal(fullCalls, 2);
  assert.equal(snap3.entries.length, 0);
  assert.equal(metaSource.peekNsfwZone(), false);

  // 满 10 分钟兜底周期后，即使 metaStamp 未变也做一次全量同步（收敛他人点赞/改名）。
  clock += COMMUNITY_FULL_REFRESH_MS + 1;
  await metaSource.load({ checkMeta: true });
  assert.equal(fullCalls, 3);

  // meta 与 full 均故障时必须 fail-closed 清空缓存。
  metaFail = true; fullFail = true;
  clock += COMMUNITY_META_POLL_MS;
  await assert.rejects(metaSource.load({ checkMeta: true }), /full offline/);
  assert.equal(metaSource.peek(), null);
}

// 公私分离合表：ETag 304 复用公共快照、sessionStorage 保鲜刚点过的赞数、跨标签页红心兜底 ≥1、my-likes 降级。
{
  const bag = new Map();
  const mockStorage = {
    getItem: key => (bag.has(key) ? bag.get(key) : null),
    setItem: (key, value) => { bag.set(key, String(value)); },
    removeItem: key => { bag.delete(key); },
  };
  let clock = 10_000;
  let serverEtag = 'W/"cp-v1"';
  let serverCachedAt = 9_000;
  let serverEntries = [{ ...post, likeCount: 0, liked: false }];
  let serverMyLikes = { available: true, hasActor: true, ids: [] };
  let lastIfNoneMatch = null;
  let public200Count = 0;
  let public304Count = 0;
  const fetcher = async (url, options = {}) => {
    if (url.endsWith('?view=my-likes')) {
      return { ok: true, json: async () => serverMyLikes };
    }
    lastIfNoneMatch = options.headers?.['If-None-Match'] || null;
    if (lastIfNoneMatch && lastIfNoneMatch === serverEtag) {
      public304Count += 1;
      return { ok: false, status: 304, headers: new Headers({ etag: serverEtag }) };
    }
    public200Count += 1;
    return {
      ok: true,
      status: 200,
      headers: new Headers({ etag: serverEtag }),
      json: async () => ({
        ...raw,
        revision: 'rev-p1',
        metaStamp: 'ms-p1',
        cachedAt: serverCachedAt,
        features: { likes: true, nsfwZone: false },
        entries: serverEntries,
      }),
    };
  };

  const tab1 = createCommunitySource({ now: () => clock, storage: mockStorage, fetcher });
  const snap1 = await tab1.load();
  assert.equal(public200Count, 1);
  assert.equal(snap1.entries[0].liked, false);
  assert.equal(snap1.entries[0].likeCount, 0);

  // 未确认的失败写入不得写进 sessionStorage；确认成功后写入。
  tab1.trackLikeUpdate({ communityId: post.id, liked: true, likeCount: 1 }, false, false);
  assert.equal(bag.size, 0, '失败回滚不得写入近期点赞缓存');
  clock += 1_000; // 11_000 > serverCachedAt(9_000)
  tab1.trackLikeUpdate({ communityId: post.id, liked: true, likeCount: 1 }, false, true);
  assert.equal(bag.size, 1);

  // 模拟 F5 刷新（新 source 实例）：公共缓存仍停在 9_000 的旧数字 0，my-likes 返回已赞，合并后应为 liked=true, likeCount=1。
  serverMyLikes = { available: true, hasActor: true, ids: [post.id] };
  const tabReload = createCommunitySource({ now: () => clock, storage: mockStorage, fetcher });
  const reloaded = await tabReload.load();
  assert.equal(reloaded.entries[0].liked, true);
  assert.equal(reloaded.entries[0].likeCount, 1, '刷新后命中旧公共缓存也不得出现红心配 0');

  // 满冷却期自动刷新：发送 If-None-Match 命中 304，零重下且直接复用缓存对象。
  clock += COMMUNITY_REFRESH_MS + 1;
  const cachedReuse = await tabReload.load();
  assert.equal(lastIfNoneMatch, 'W/"cp-v1"');
  assert.equal(public304Count, 1);
  assert.equal(cachedReuse.entries[0].likeCount, 1);

  // 显式 force 跳过 If-None-Match，拿到服务端重建后的新缓存（cachedAt >= recent.at）并自动清理过期 sessionStorage。
  serverEtag = 'W/"cp-v2"';
  serverCachedAt = 12_000;
  serverEntries = [{ ...post, likeCount: 5, liked: false }];
  const forced = await tabReload.load({ force: true });
  assert.equal(lastIfNoneMatch, null, 'force 刷新不带 If-None-Match');
  assert.equal(forced.entries[0].likeCount, 5);
  assert.equal(bag.size, 0, '服务端缓存已晚于本机写入时应清理 sessionStorage 条目');

  // 跨标签页无 sessionStorage 时，若 my-likes 返回已赞而公共缓存仍为 0，兜底至少显示 1。
  serverCachedAt = 12_000;
  serverEntries = [{ ...post, likeCount: 0, liked: false }];
  const crossTab = createCommunitySource({ now: () => clock, storage: null, fetcher });
  assert.equal((await crossTab.load()).entries[0].likeCount, 1, '跨标签页红心兜底至少显示 1');

  // 模拟本机时钟比服务端慢 2 分钟（Windows 常见时间偏移）：借助 my-likes.serverNow 对齐后，刚点的赞数仍不早退。
  {
    const skewBag = new Map();
    const skewStorage = {
      getItem: key => (skewBag.has(key) ? skewBag.get(key) : null),
      setItem: (key, value) => { skewBag.set(key, String(value)); },
      removeItem: key => { skewBag.delete(key); },
    };
    let clientNow = 100_000;
    const serverRealNow = () => clientNow + 120_000;
    const cachedAtBeforeLike = serverRealNow() - 5_000; // 215_000 > clientNow(100_000)
    let likedOnServer = [];
    const skewFetcher = async (url) => {
      if (url.endsWith('?view=my-likes')) {
        return { ok: true, json: async () => ({ available: true, hasActor: true, ids: likedOnServer, serverNow: serverRealNow() }) };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ etag: 'W/"cp-skew"' }),
        json: async () => ({
          ...raw,
          revision: 'rev-s1',
          metaStamp: 'ms-s1',
          cachedAt: cachedAtBeforeLike,
          features: { likes: true, nsfwZone: false },
          entries: [{ ...post, likeCount: 4, liked: false }],
        }),
      };
    };
    const tabSkew = createCommunitySource({ now: () => clientNow, storage: skewStorage, fetcher: skewFetcher });
    await tabSkew.load();
    clientNow += 2_000;
    tabSkew.trackLikeUpdate({ communityId: post.id, liked: true, likeCount: 5 }, false, true);
    likedOnServer = [post.id];
    const tabSkewReload = createCommunitySource({ now: () => clientNow, storage: skewStorage, fetcher: skewFetcher });
    const skewLoaded = await tabSkewReload.load();
    assert.equal(skewLoaded.entries[0].liked, true);
    assert.equal(skewLoaded.entries[0].likeCount, 5, '本机时钟落后服务端时仍应保鲜本机确认的赞数');
  }

  // my-likes 返回 available=false 时关闭点赞能力；后续即便 public 命中 304，只要 my-likes 恢复也必须恢复点赞能力。
  serverMyLikes = { available: false, hasActor: true, ids: [] };
  const degraded = await crossTab.load({ force: true });
  assert.equal(degraded.communityFeatures.likes, false);
  assert.equal(degraded.entries[0].likeCount, 0);
  serverMyLikes = { available: true, hasActor: false, ids: [] };
  clock += COMMUNITY_REFRESH_MS + 1;
  const recoveredOn304 = await crossTab.load();
  assert.equal(lastIfNoneMatch, serverEtag);
  assert.equal(recoveredOn304.communityFeatures.likes, true, 'my-likes 恢复后即使 public 命中 304 也必须重新开启点赞');
}

// 后台合并套图：旧 ID → 套图 ID。只收指向本次列表里的条目、自身不在列表里的；深链、书目上的收藏别名跟着走。
{
  const aliased = adaptCommunityCodex({ entries: [post, { ...post, id: 'live' }], entryAliases: {
    'merged-away': 'post-1', 'post-1': 'post-1', 'to-missing': 'gone', live: 'post-1', ' spaced': 'post-1', bad: 7,
  } });
  assert.deepEqual(aliased.entryAliases, { 'merged-away': 'post-1' });
  assert.equal(adaptCommunityCodex({ entries: [post], entryAliases: { x: 'gone' } }).entryAliases, undefined);
  assert.notEqual(aliased.communityContentStamp, adaptCommunityCodex({ entries: [post] }).communityContentStamp);
  const book = normalizeCodex(aliased, COMMUNITY_META);
  assert.equal(resolveDeepLinkEntry(book, 'merged-away')?.id, 'post-1', '旧深链打开套图');
  assert.equal(resolveDeepLinkEntry(book, 'post-1')?.id, 'post-1');

  const saved = state.codexes;
  let changes = 0;
  onCommunityAliasesChange(() => { changes += 1; });
  state.codexes = withCommunityCodex([{ id: 'book' }]);
  const meta = state.codexes.find(codex => codex.id === COMMUNITY_META.id);
  syncCommunityAliases(aliased.entryAliases);
  assert.deepEqual(meta.entryAliases, { 'merged-away': 'post-1' });
  syncCommunityAliases({ 'merged-away': 'post-1' });
  assert.equal(changes, 1, '没变就不通知收藏库');
  syncCommunityAliases(undefined);
  assert.equal(meta.entryAliases, undefined);
  assert.equal(changes, 2);
  onCommunityAliasesChange(() => {});
  state.codexes = saved;
}

console.log('community codex adapter, grading, cache, search, virtual views and same-image routes passed');
