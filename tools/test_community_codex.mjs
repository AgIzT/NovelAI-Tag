// 仅内存夹具：集中适配、访问门控、动态缓存、虚拟视图和同图深链。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { adaptCommunityCodex, communityAuthorKey, COMMUNITY_FULL_REFRESH_MS, COMMUNITY_META, COMMUNITY_META_POLL_MS, COMMUNITY_REFRESH_MS, COMMUNITY_VISIBLE_COOLDOWN_MS, createCommunitySource, withCommunityCodex } from '../site/assets/app/community-codex.js';
import { replaceCommunityEntries } from '../site/assets/app/community-refresh.js';
import { normalizeCodex, onCommunityAliasesChange, syncCommunityAliases } from '../site/assets/app/data.js';
import { isEntryAccessBlocked } from '../site/assets/app/access.js';
import { positiveBlockingFields } from '../site/assets/app/content-blocking-core.js';
import { state } from '../site/assets/app/state.js';
import { STRINGS_R2_BASE } from '../site/assets/community/constants.js';
import { searchableText, parseSearchQuery, matchSearchPlan } from '../site/assets/app/search.js';
import { atlasUrlForRoute, readUrlState, openEntryDeepLink, setRouterActions, resolveDeepLinkEntry } from '../site/assets/app/router.js';
import { esc } from '../site/assets/app/utils.js';

globalThis.document = { baseURI: 'https://example.com/', addEventListener() {}, querySelector: () => null,
  querySelectorAll: () => [], body: { classList: { contains: () => false } } };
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

let now = 1, count = 0, fail = false, current = raw;
const source = createCommunitySource({ now: () => now, fetcher: async (url, options) => {
  count++;
  assert.equal(url, 'https://example.com/api/community');
  assert.equal(options.cache, 'no-store');
  if (fail) throw new Error('offline');
  return { ok: true, json: async () => current };
} });
const [first, concurrent] = await Promise.all([source.load(), source.load()]);
assert.equal(first, concurrent); assert.equal(count, 1);
await source.load(); assert.equal(count, 1);
current = { ...raw, entries: [], revision: 'rev-2' };
await source.load({ force: true }); assert.equal(source.peek().entries.length, 0);
now += COMMUNITY_REFRESH_MS + 1;
fail = true;
await assert.rejects(source.load(), /offline/);
assert.equal(source.peek(), null, '不能用旧 API、静态 strings 或示例回填下架内容');
fail = false; current = raw;
assert.equal((await source.load()).entries.length, 4);

{
  const requests = [];
  const waitingSource = createCommunitySource({ fetcher: () => new Promise((resolve, reject) => requests.push({ resolve, reject })) });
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
  const hub = await readFile(new URL('../site/assets/app/community-hub.js', import.meta.url), 'utf8');
  const authors = hub.slice(hub.indexOf('function popularAuthors('), hub.indexOf('function names('));
  const buttons = hub.slice(hub.indexOf('function button('), hub.indexOf('function group('));
  const popularAuthors = new Function('communityAuthorKey', 'esc', authors + buttons + '\nreturn popularAuthors;')(communityAuthorKey, esc);
  const markup = popularAuthors([
    { author: 'Alice', authorUid: 1042 },
    { author: 'Alice', authorUid: 1043 },
    { author: 'Alice #1042', authorUid: 1044 },
    { author: 'Alice #1042 #1044', authorUid: 1045 },
    { author: 'Alice' },
    { author: 'Alice (历史)' },
  ]);
  const labels = new Map([...markup.matchAll(/data-value="([^"]+)"[^>]*>(.*?)<\/button>/g)]
    .map(([, key, content]) => [key, content.replace(/<[^>]+>/g, '').trim()]));
  assert.equal(labels.size, 6, '同名、包含 UID 的昵称与历史作者各有独立筛选键');
  assert.equal(new Set(labels.values()).size, 6, '后缀与其他原名碰撞时最终可见标签仍各自唯一');
  assert.equal(labels.get('uid:1042'), 'Alice #1042');
  assert.equal(labels.get('legacy:Alice'), 'Alice (历史)');
}

{
  let reply;
  const waitingSource = createCommunitySource({ fetcher: () => new Promise(resolve => { reply = resolve; }) });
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
  const fresh = waitingSource.load({ force: true });
  respond(true, 11);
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
    fetcher: async (url) => {
      if (url.endsWith('?view=meta')) {
        metaCalls += 1;
        if (metaFail) throw new Error('meta offline');
        return { ok: true, json: async () => metaState };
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
  assert.equal(metaCalls, 1);
  assert.equal(fullCalls, 0, 'readMeta 不得触发全量拉取');
  await metaSource.readMeta();
  assert.equal(metaCalls, 1, '冷却期内复用 meta 结果');

  // 首次全量加载后，checkMeta 仅调 ?view=meta；stamp 不变时不重拉全量。
  const snap1 = await metaSource.load();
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

  // 满 5 分钟兜底周期后，即使 metaStamp 未变也做一次全量同步（收敛他人点赞/改名）。
  clock += COMMUNITY_FULL_REFRESH_MS + 1;
  await metaSource.load({ checkMeta: true });
  assert.equal(fullCalls, 3);

  // meta 与 full 均故障时必须 fail-closed 清空缓存。
  metaFail = true; fullFail = true;
  clock += COMMUNITY_META_POLL_MS;
  await assert.rejects(metaSource.load({ checkMeta: true }), /full offline/);
  assert.equal(metaSource.peek(), null);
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
