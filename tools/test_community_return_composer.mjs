// 离线验证返图选择、套图拆合、公开稿补标、逐张重试及匿名反馈。无网络和生产写入。
import assert from 'node:assert/strict';
import { draftFrom, editPayload, assessEdit } from '../submissions-ui/src/edit.js';
import { emptyDraft, needsReplacement, removeImage, sourceOf } from '../submissions-ui/src/composer/draft.js';
import {
  combineCandidates, combineReturns, linkedSources, markReturnChoice, newReturnChoice,
  sourceSelected, splitReturns, toggleSource,
} from '../submissions-ui/src/return-choice.js';
import { matchReturnWorks } from '../site/assets/community/return-match.js';
import { sendDraft } from '../site/assets/community/compose-send.js';
import { uploadedBody } from '../site/assets/community/upload-client.js';

const a = 'aaabbbcc', b = 'ccddaaee', x = '00112233';
const first = { id: a, hit: true, score: 81, imageKey: 'imageA' };
const second = { id: b, hit: true, score: 95, imageKey: 'imageB' };
const outsider = { id: x, hit: false, score: 45 };
const suggestions = combineCandidates([[first, outsider], [second, { ...first, hit: false }, outsider]]);
assert.deepEqual(suggestions.map(row => row.id), [b, a, x]);
assert.equal(suggestions[1].imageKey, first.imageKey);
const source = sourceOf({ prompt: 'same prompt', returnSourceIds: [a] });
assert.equal(needsReplacement(source, sourceOf({ ...source })), false);
assert.equal(needsReplacement(source, sourceOf({ ...source, returnSourceIds: [b] })), true);
assert.ok(sourceOf({ returnSourceIds: [a] }));
assert.deepEqual(sourceOf({ prompt: 'scene', returnSourceIds: [a, b] }, id => id === b).returnSourceIds, [b]);
assert.equal(sourceOf({ returnSourceIds: [a] }, () => false), null);

// 历史来源 B 并入套图 A，而编辑稿因套图合并早于 A。原 ID 只参与现有关联，不能变成可新选的来源。
{
  const works = [{ id: a, title: '新套图', firstPublishedAt: 200 }, { id: x, title: '其它', firstPublishedAt: 20 }];
  const options = { aliases: { [b]: a } };
  const candidates = ids => matchReturnWorks(works, { before: 100, returnSourceIds: ids }, options);
  assert.deepEqual(candidates([]).map(row => row.id), [x]);
  const rows = candidates([b]), merged = rows.find(row => row.id === a);
  assert.equal(linkedSources([b], rows)[0].title, '新套图');
  assert.equal(sourceSelected([b], merged), true);
  assert.deepEqual(toggleSource([b], rows.find(row => row.id === x)), [b, x]);
  assert.deepEqual(toggleSource([b], merged), []);
  assert.deepEqual(toggleSource([], merged), [b]);
  const duplicate = linkedSources([b, a], candidates([b, a]));
  assert.equal(duplicate.length, 1);
  assert.deepEqual(toggleSource([b, a], duplicate[0]), []);
  assert.equal(linkedSources([b], matchReturnWorks(works, { before: 100, returnSourceIds: [b] },
    { ...options, visible: row => row.id !== a }))[0].title, '当前不可见');
  assert.equal(linkedSources([b], matchReturnWorks(works, { nsfw: true, returnSourceIds: [b] }, options))[0].title, '当前不可见');
}

function asked() {
  return { ...newReturnChoice(), shown: true, suggested: [a, b] };
}
function image(requestKey) {
  return { requestKey, prompt: 'landscape', negative: '', model: '', characterPrompts: [], category: '整图分享',
    title: 'example', width: 24, height: 24, upload: {}, url: URL.createObjectURL(new Blob(['demo'])) };
}
function state() {
  return { ...emptyDraft('整图分享'), files: [image('imageA'), image('imageB')], generation: 1, consent: true, parsing: 0 };
}
const choice = asked();
markReturnChoice(choice, [], suggestions, true);
assert.equal(choice.outcome, 'no');
assert.equal(choice.quiet, true);
markReturnChoice(choice, [x], suggestions);
assert.equal(choice.outcome, 'no', '手动关联其它作品不等于接受了推荐');
markReturnChoice(choice, [b, a], suggestions);
assert.equal(choice.outcome, 'yes');
markReturnChoice(choice, [b], suggestions);
assert.equal(choice.outcome, 'yes');
markReturnChoice(choice, [], suggestions);
assert.equal(choice.outcome, 'removed');
assert.equal(newReturnChoice([a]).quiet, true);

const draft = state();
draft.returnChoice = asked();
markReturnChoice(draft.returnChoice, [b], suggestions);
splitReturns(draft);
assert.deepEqual(draft.files.map(row => row.returnChoice.ids), [[], [b]], '多图稿的来源只保留在命中那张图');
markReturnChoice(draft.files[0].returnChoice, [a], suggestions);
draft.returnChoice = combineReturns(draft.files);
assert.deepEqual(draft.returnChoice.ids, [a, b]);
markReturnChoice(draft.returnChoice, [b], suggestions);
splitReturns(draft);
assert.deepEqual(draft.files.map(row => row.returnChoice.ids), [[], [b]], '取消的来源切回逐张后不复活');
draft.mode = 'batch';
removeImage(draft, 0);
assert.deepEqual(draft.returnChoice.ids, [b]);
assert.equal(draft.mode, 'set');
assert.equal(uploadedBody(draft.files, { returnSourceIds: [] }).has('returnSourceIds'), false);
const oldReference = { codexId: 'book', entryId: 'old' };
const body = uploadedBody(draft.files, { refEntry: oldReference, returnSourceIds: [b] });
assert.deepEqual(JSON.parse(body.get('returnSourceIds')), [b]);
assert.deepEqual(JSON.parse(body.get('refEntry')), oldReference);
URL.revokeObjectURL(draft.files[0].url);

for (const scope of ['full', 'amend']) {
  const data = { scope, category: '整图分享', prompt: 'portrait', limits: { tags: 8 }, images: ['1'],
    fields: { returnSourceIds: [a], category: '整图分享', title: 'name' } };
  const start = draftFrom(data), editing = { data, start, draft: { ...start } };
  assert.equal(assessEdit(editing).valid, false);
  for (const ids of [[a, b], []]) {
    editing.draft.returnSourceIds = ids;
    const status = assessEdit(editing);
    assert.equal(status.valid, true);
    assert.equal(status.note.review, false);
    assert.deepEqual(editPayload(editing, status.changes), { returnSourceIds: ids });
  }
}

const realFetch = globalThis.fetch;
const p = state(), bodies = [], feedback = [];
try {
  p.mode = 'batch';
  for (const item of p.files) item.returnChoice = asked();
  markReturnChoice(p.files[0].returnChoice, [b, a], suggestions);
  globalThis.fetch = async (path, { body }) => {
    if (path === '/api/submit-upload') return Response.json({ ok: true, missing: [] });
    assert.equal(path, '/api/submit');
    bodies.push(body.get('returnSourceIds'));
    if (bodies.length === 2) throw Error('模拟中断');
    return Response.json({ ok: true, id: String(bodies.length) });
  };
  const options = { account: {}, finish() {}, onReturnFeedback: value => feedback.push(value) };
  assert.equal(await sendDraft(p, options), false);
  assert.deepEqual(feedback, ['yes']);
  assert.equal(await sendDraft(p, options), true);
  assert.deepEqual(feedback, ['yes', 'skip']);
  assert.deepEqual(bodies, [JSON.stringify([b, a]), null, null]);
} finally {
  globalThis.fetch = realFetch;
  for (const item of p.files) URL.revokeObjectURL(item.url);
}
console.log('community return composer: PASS');
