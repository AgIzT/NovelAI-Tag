// 合成词、公开记录和内存已读状态，不加载真实投稿。
import assert from 'node:assert/strict';
import {
  RETURN_THRESHOLD, RETURN_MIN_WORDS, matchReturnWorks, returnWords, styleDictionary, wordFeatures, wordScore,
} from '../site/assets/community/return-match.js';
import { fullPromptKey, relationsFor, workPrompts } from '../site/assets/community/return-relations.js';
import { markReturnsRead, returnNotices } from '../site/assets/community/return-notices.js';
import { parseSiteMetrics } from '../site/assets/site-metrics-contract.js';

const words = (start = 0, count = 50) => Array.from({ length: count }, (_, i) => 'term' + (i + start)).join(', ');
const work = (id, extra) => ({ id, communityId: id, tags: words(), createdAt: 1, ...extra });
const prompt = { prompt: words() };
const features = tags => wordFeatures({ tags }, new Map());
const ids = rows => rows.map(r => r.id);
assert.equal(RETURN_THRESHOLD, 78);
assert.equal(RETURN_MIN_WORDS, 40);
assert.deepEqual(returnWords({
  tags: 'A_b 金发, very aesthetic, masterpiece, no text', negative: 'not counted',
  characterPrompts: ['Y', { prompt: 'RED hair', negative: 'not counted' }],
}), ['a_b', '金', '发', 'y', 'red', 'hair']);
assert.equal(wordScore(features('red hair, blue eyes'), features('red eyes, blue hair, hair')), 100);
assert.equal(wordScore(features(''), features('')), 0);
assert.equal(wordScore(features(words()), features(words(11))), 78);
assert.equal(wordScore(features(words()), features(words(12))), 76);
const input = [
  work('yes', { tags: words(11) }), work('close', { tags: words(12) }),
  work('short', { tags: words(0, 39) }), work('own', { authorUid: 42 }), work('receipt'),
  work('adult', { rating: 'restricted' }), work('unsupported', { rating: 'r18g' }),
  work('preview', { catalogSource: 'production-public' }), work('blocked'),
  work('later', { createdAt: 3 }), work('editing', { createdAt: 3 }),
];
const rows = matchReturnWorks(input, { ...prompt, excludeId: 'editing' }, {
  uid: 42, owned: new Set(['receipt']), visible: e => e.id !== 'blocked',
});
assert.deepEqual(ids(rows), ['yes', 'close', 'short']);
assert.deepEqual(ids(rows.filter(r => r.hit)), ['yes']);
assert.equal(matchReturnWorks([work('x')], { ...prompt, pure: true })[0].hit, false);
assert.equal(matchReturnWorks([work('x')], { prompt: words(0, 39) })[0].hit, false);
assert.equal(matchReturnWorks([work('x')], { prompt: words(0, 39), characterPrompts: [{ prompt: 'term39' }] })[0].hit, true);
const pure = { communityTags: ['纯画师串'] };
const styles = styleDictionary([work('s', pure), work('t', { ...pure, tags: words(100), nsfw: true })]);
assert.equal(wordFeatures({ tags: words() }, styles).count, 0);
assert.equal(wordFeatures({ tags: words(100) }, styles).count, 50);
assert.equal(wordFeatures({ tags: words(0, 4) }, styles).count, 4);
const tail = wordFeatures({ tags: words() + ', x term3 x' }, styles);
assert.equal(tail.count, 3);
assert.deepEqual([...tail.words], ['x', 'term3']);
assert.equal(matchReturnWorks([work('style', pure), work('same')], prompt).some(r => r.hit), false);

const key = fullPromptKey({ tags: ' a， b, ', characterPrompts: [{ prompt: 'cat' }] });
assert.equal(key, fullPromptKey({ tags: 'a,b', characterPrompts: ['cat'] }));
assert.notEqual(key, fullPromptKey({ tags: 'a,b', characterPrompts: [{ label: 'char2', prompt: 'cat' }] }));
assert.equal(fullPromptKey({ characterPrompts: ['', 'cat'] }), fullPromptKey({ characterPrompts: [{ label: 'char2', prompt: 'cat' }] }));
assert.notEqual(key, fullPromptKey({ tags: 'a,b', characterPrompts: [{ prompt: 'cat', negative: 'x' }] }));
assert.notEqual(key, fullPromptKey({ tags: 'a,b', negative: 'x', characterPrompts: ['cat'] }));
assert.equal(fullPromptKey({ negative: 'alone' }), '');
assert.equal(workPrompts({ tags: 'cover', communityPromptDefaults: { tags: 'base' }, images: [{}, { rawTag: '' }] })[1].tags, '');
const a = work('a', { authorUid: 2 }), b = work('b', {
  images: [{}, { rawTag: 'different' }, {}], authorUid: 3, returnSourceIds: ['a', 'a', 'missing', 'adult'], createdAt: 3,
}), c = work('c', { authorUid: 2, tags: 'different' });
const all = [a, b, c, work('adult', { nsfw: true })];
assert.deepEqual(ids(relationsFor(a, all).peers), ['b']);
assert.deepEqual(ids(relationsFor(a, all).returns), ['b']);
assert.deepEqual(ids(relationsFor(b, all).sources), ['a']);
assert.deepEqual(ids(relationsFor(c, all).peers), ['b']);
assert.deepEqual(ids(relationsFor(c, all).returns), []);
assert.deepEqual(relationsFor(a, all, e => e !== b), { sources: [], returns: [], peers: [] });

globalThis.document = new EventTarget();
const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
const catalog = new Map([a, c, { ...b, returnSourceIds: ['a', 'c'] }].map(e => [e.id, e]));
const list = (uid = 2, allowed = () => true) => returnNotices(catalog, uid, new Set(), allowed);
assert.equal(list().length, 1);
assert.deepEqual(ids(list()[0].sources), ['a', 'c']);
assert.equal(list()[0].unread, true);
assert.equal(list(3).length, 0);
assert.equal(list(2, e => e.id !== 'b').length, 0);
markReturnsRead(2, list(2, e => e !== c));
assert.equal(list()[0].unread, true);
markReturnsRead(2, list());
assert.equal(list()[0].unread, false);
assert.equal(returnNotices(catalog, null, new Set(['a']), () => true)[0].unread, true);
catalog.delete('b');
assert.equal(list().length, 0);

const event = detail => ({ name: 'community_return', detail });
const parse = (...events) => parseSiteMetrics({ v: 1, events });
assert.equal(parse(...['shown', 'yes', 'no', 'skip', 'removed'].map(event)).length, 5);
assert.equal(parse({ ...event('shown'), id: 'abc' }), null);
assert.equal(parse(event('unknown')), null);
console.log('community return matching: PASS');
