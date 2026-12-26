// 人工判断与线上算法的实际表现分开记录。只在本机读样本，不请求站点，不给作品添加关系。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  matchReturnWorks, RETURN_MIN_WORDS, RETURN_THRESHOLD, styleDictionary, wordFeatures, wordScore,
} from '../site/assets/community/return-match.js';

const file = process.argv[2] || new URL('./fixtures/community_return_samples.json', import.meta.url);
const samples = JSON.parse(readFileSync(file, 'utf8'));
assert.equal(samples.length, 7);
assert.equal(new Set(samples.map(row => row.name)).size, samples.length);
assert.equal(samples.filter(row => row.shouldAsk).length, 1);

// 一篇可含多图。先用正式入口判断是否会询问，再单独算出低于词数门槛时的诊断分。
function replay({ name, earlier, later, styles, shouldAsk, baseline }) {
  assert.equal(typeof shouldAsk, 'boolean');
  assert.ok(earlier.length && later.length);
  const source = {
    id: 'source', createdAt: 1,
    images: earlier.map(({ tags, ...fields }) => ({ ...fields, rawTag: tags })),
  };
  const library = styles.map((tags, i) => ({ id: 'style-' + i, tags, communityTags: ['纯画师串'] }));
  const catalog = [source, ...library];
  const responses = later.map(({ tags, negative, characterPrompts }) =>
    matchReturnWorks(catalog, { prompt: tags, negative, characterPrompts, before: 2 })
      .find(item => item.id === source.id));
  assert.ok(responses.every(Boolean), name + ' 丢失候选');
  const asked = responses.some(candidate => candidate.hit);
  const dict = styleDictionary(library);
  const features = image => wordFeatures(image, dict);
  const a = earlier.map(features), b = later.map(features);
  const words = [a, b].map(group => group.map(f => f.count));
  const scores = a.flatMap(x => b.map(y => Number(wordScore(x, y).toFixed(2))));
  const short = words.some(group => Math.max(...group) < RETURN_MIN_WORDS);
  const result = shouldAsk ? (asked ? '命中' : '漏问') : (asked ? '误问' : '未打扰');
  const counts = words.map(group => group.join('/')).join(' → ');
  console.log(`${name}　${counts} 词　${Math.max(...scores).toFixed(2)}%　${result}${short ? '（未过词数门槛）' : ''}`);
  assert.deepEqual({ words, scores }, baseline, name + ' 逐图分数或词数变动，请与原始样本核对');
  return { name, shouldAsk, asked };
}

console.log(`当前门槛为 ${RETURN_MIN_WORDS} 词、${RETURN_THRESHOLD}%。依次显示早稿和后稿词数、最高诊断分、询问结果。`);
const rows = samples.map(replay);
const missed = rows.filter(r => r.shouldAsk && !r.asked);
const extra = rows.filter(r => !r.shouldAsk && r.asked);
console.log(`人工确认返图 1 组，模板创作 6 组。漏问 ${missed.length} 组，误问 ${extra.length} 组。`);
// 目前长句样本会漏问。允许以后命中，不能把该漏问当成正确答案，也不能额外打扰六组模板创作。
assert.deepEqual(extra.map(r => r.name), [], '出现模板误问');
console.log('community return samples: PASS');
