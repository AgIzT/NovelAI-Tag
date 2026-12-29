// 附属词条：归属、收成一张卡、换面和拼词。只用合成词条，不读 site/data。
import assert from 'node:assert/strict';

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { state } = await import('../site/assets/app/state.js');
const {
  cardEntries, cardFace, entryGroup, linkKind, linkedParent, memberTitle, namedEntry, setCardFace,
} = await import('../site/assets/app/entry-links.js');
const { cardBase, hasWarning, joinPrompt, mergeParts, plainName, shortName, withParts } = await import('../site/assets/app/link-words.js');

let serial = 0;
const entry = (title, extra = {}) => ({
  id: extra.id || `t-${++serial}`, title, tags: extra.tags ?? 'tag', path: extra.path || ['场景'],
  image: extra.image ?? 'images/x.webp', ...extra,
});
const open = (entries, id = 'suozhang') => {
  state.codex = { id, entries };
  state.list = entries;
  state.query = '';
  return entries;
};

// 标题分类
for (const [title, kind] of [
  ['原版服装', 'part'], ['原版人物', 'part'], ['原版动作（第一人称）', 'part'],
  ['原版', 'ver'], ['原版（似乎是男友）', 'ver'], ['原版r18版本', 'ver'], ['原版自然语言', 'ver'],
  ['其他版本2（夜景）', 'ver'], ['其它版本', 'ver'], ['原版负面', 'alone'], ['塔楼遥望', ''], ['附带原版', ''],
]) assert.equal(linkKind(entry(title)), kind, title);

// 归属：一律平铺在最近的普通词条下；没图、换了目录或拿不准的留作独立卡
{
  const [a, a1, a2, b, noImage, c, elsewhere, negative] = open([
    entry('面前拔刀'), entry('其他版本1'), entry('原版服装'),
    entry('战法对决'), entry('原版服装', { image: '' }),
    entry('雨夜'), entry('原版', { path: ['别处'] }), entry('原版负面'),
  ]);
  const group = entryGroup(a);
  assert.deepEqual(group.members, [a, a1, a2]);
  assert.deepEqual(group.parts, [a2]);
  assert.deepEqual(group.versions, [a, a1]);
  assert.equal(linkedParent(a2), a, '跟在其他版本后面的服装仍归母条');
  assert.equal(entryGroup(a2).anchor, a);
  for (const alone of [b, noImage, c, elsewhere, negative]) assert.equal(entryGroup(alone), null, alone.title);
  assert.deepEqual(cardEntries(state.list), [a, b, noImage, c, elsewhere, negative]);
  assert.equal(state.list.length, 8, '条数仍按词条算');
}

// 中间夹着附注的几条按表纠正
{
  const [parent, note, kid] = open([
    entry('传统蓝白爱丽丝', { id: 'suozhang-0211' }), entry('附注', { id: 'suozhang-0212' }), entry('其他版本', { id: 'suozhang-0213' }),
  ]);
  assert.equal(linkedParent(kid), parent);
  assert.equal(entryGroup(note), null);
}

// 别的书、收藏页和本地编辑不收
{
  const list = open([entry('甲'), entry('原版服装')], 'strings');
  assert.equal(entryGroup(list[0]), null);
  assert.equal(cardEntries(list), list, '没有附属时原样返回');
  const own = open([entry('甲'), entry('原版服装')]);
  state.favoritesView = true;
  assert.equal(entryGroup(own[0]), null);
  state.favoritesView = false;
  assert.ok(entryGroup(own[0]));
}

// 分级锁住的附属不露面，母条照常
{
  const [a] = open([entry('甲'), entry('原版r18版本', { rating: 'nsfw' })]);
  state.allowNsfw = false;
  const group = entryGroup(a);
  assert.equal(group, null);
  state.allowNsfw = true;
  assert.equal(entryGroup(a).members.length, 2);
}

// 搜索只命中附属时翻到那面；换面后记住，服装面的词接到最后看过的那一版
{
  const all = open([entry('甲'), entry('其他版本'), entry('原版服装')]);
  const [a, version, outfit] = all;
  assert.equal(cardFace(a), a);
  state.list = [outfit];
  assert.deepEqual(cardEntries(state.list), [a]);
  assert.equal(cardFace(a), outfit);
  state.list = all;
  setCardFace(a, version);
  setCardFace(a, outfit);
  assert.equal(cardFace(a), outfit);
  assert.equal(cardBase(entryGroup(a), outfit), version);
  assert.equal(cardBase(entryGroup(a), a), a);
  state.query = '新的词';
  assert.equal(cardFace(a), a, '换了搜索词从头算');
  state.query = '';
}

// 名字
{
  const [a, kid] = open([entry('塔楼遥望'), entry('其他版本1（第一人称追逐）')]);
  assert.equal(shortName(kid), '其他版本1');
  assert.equal(plainName(kid), '版本1');
  assert.equal(plainName(entry('原版服装')), '服装');
  assert.equal(memberTitle(kid), '塔楼遥望 · 其他版本1（第一人称追逐）');
  assert.equal(memberTitle(a), '塔楼遥望');
  assert.equal(namedEntry(a), a);
  assert.notEqual(namedEntry(kid), kid);
  assert.equal(kid.title, '其他版本1（第一人称追逐）', '不改原词条');
  assert.ok(hasWarning(entry('原版r18版本')));
  assert.ok(!hasWarning(kid));
}

// 拼词：补逗号、补没收尾的权重、画在图里的字留在最后
assert.equal(joinPrompt('1girl, solo', 'black dress,'), '1girl, solo,\nblack dress,');
assert.equal(joinPrompt('1girl,', 'black dress,'), '1girl,\nblack dress,');
assert.equal(joinPrompt('', 'black dress'), 'black dress');
assert.equal(joinPrompt('1girl', ' '), '1girl');
assert.equal(joinPrompt('1girl, 1.3::running, alley', 'black dress'), '1girl, 1.3::running, alley::,\nblack dress');
assert.equal(joinPrompt('1girl, {{running', 'black dress'), '1girl, {{running}},\nblack dress');
assert.equal(joinPrompt('1.3::running::, {alley}', 'black dress'), '1.3::running::, {alley},\nblack dress');
assert.equal(joinPrompt('1girl, text: HELLO', 'black dress,'), '1girl,\nblack dress,\ntext: HELLO');

// 按角色标签对位，没有的整格新增
{
  const char = (label, prompt) => ({ label, prompt, negative: '' });
  const [a, part] = open([
    entry('甲', { tags: '2girls', characterPrompts: [char('char1', 'girl, smile'), char('char2', 'girl, angry')] }),
    entry('原版服装', { tags: 'rain', characterPrompts: [char('char2', 'red dress'), char('char3', 'suit')] }),
  ]);
  const merged = mergeParts(a, [part]);
  assert.equal(merged.tags, '2girls,\nrain');
  assert.deepEqual(merged.tagsFrom, [part]);
  assert.deepEqual(merged.characterPrompts.map(item => item.prompt), ['girl, smile', 'girl, angry,\nred dress', 'suit']);
  assert.deepEqual(merged.characterPrompts.map(item => item.added.length), [0, 1, 0]);
  assert.equal(merged.characterPrompts[2].fresh, part);
  assert.equal(a.characterPrompts[1].prompt, 'girl, angry', '不改原词条');
  const whole = withParts(a, [part]);
  assert.equal(whole.title, '甲 + 原版服装');
  assert.notEqual(whole.relayKey, a.relayKey);
  assert.deepEqual(Object.keys(whole.characterPrompts[0]), ['label', 'prompt', 'negative']);
  assert.equal(withParts(a, []), a);
}

// 源稿把母条的角色编号写重了：附属的 char 几就对母条第几个角色，写出来的编号照原稿
{
  const char = (label, prompt) => ({ label, prompt, negative: '' });
  const merged = (base, part) => {
    const [a, b] = open([entry('甲', { characterPrompts: base }), entry('原版服装', { tags: '', characterPrompts: part })]);
    return mergeParts(a, [b]).characterPrompts;
  };
  const three = [char('char1', 'left'), char('char1', 'right'), char('char3', 'boy')];
  assert.deepEqual(merged(three, [char('char1', 'purple'), char('char2', 'pink')]).map(item => item.prompt),
    ['left,\npurple', 'right,\npink', 'boy']);
  assert.deepEqual(merged(three, [char('char3', 'suit'), char('char4', 'maid')]).map(item => item.prompt),
    ['left', 'right', 'boy,\nsuit', 'maid'], '超出母条人数的仍整格新增');
  assert.deepEqual(merged(three.slice(0, 2), [char('char2', 'pink')]).map(item => [item.label, item.prompt]),
    [['char1', 'left'], ['char1', 'right,\npink']]);
}

console.log('entry links tests passed');
