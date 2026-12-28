/* 附属词条的短名和拼词：把服装、动作接回母条的正向和角色词。只算文字，不碰界面。 */
import { isPart, linkedParent, memberTitle, turnOf } from './entry-links.js';
import { relayKeyFor } from './tag-relay-snapshot.js';

/* 源稿角色编号写重了，按位置对：附属第几个角色 → 母条第几个角色 */
const CHARACTER_MAP = { 'suozhang_nai5-0232': [0, 1] };

const titleOf = entry => String(entry?.title || '').trim();

/** 其他版本1（第一人称追逐）→ 其他版本1 */
export function shortName(entry) {
  const title = titleOf(entry);
  return title.replace(/\s*[（(【，,].*$/, '').trim() || title;
}

/** 原版服装 → 服装，其他版本1 → 版本1 */
export function plainName(entry) {
  return shortName(entry).replace(/^(?:原版|其[他它])(?=.)/, '').replace(/[:：,，]$/, '');
}

/** 标题自己写了警告的，角上只写字，点开才看得到图。 */
export const hasWarning = entry => /r18|警告|注意/i.test(titleOf(entry));

/** 看着部件那面时，词接到哪一版上：最后看过的那一版，没换过就是母条。 */
export function cardBase(group, face) {
  if (!isPart(face)) return face;
  const base = turnOf(group.anchor)?.base;
  return base && group.versions.includes(base) ? base : group.anchor;
}

/* 末尾的 text: 是要画在图里的字，后面再接词会被当成字画出来，所以插在它前面 */
const TEXT_TAIL = /(?<![a-z])text\s*:(?!:)[^,\n]*[,\s]*$/i;

/* 母条有权重没收尾时，直接接词会连带加权，先补上收尾 */
function openWeights(text) {
  let numeric = false, curly = 0, square = 0;
  const token = /\\.|-?(?<![\p{L}\p{N}._])\d+(?:\.\d+)?::|::|[{}[\]]/gu;
  for (const [mark] of text.matchAll(token)) {
    if (mark === '{') curly++;
    else if (mark === '}') curly = Math.max(0, curly - 1);
    else if (mark === '[') square++;
    else if (mark === ']') square = Math.max(0, square - 1);
    else if (mark === '::') numeric = false;
    else if (mark.endsWith('::')) numeric = true;
  }
  return '}'.repeat(curly) + ']'.repeat(square) + (numeric ? '::' : '');
}

export function joinPrompt(base, added) {
  const extra = String(added || '').trim();
  let head = String(base || '').trimEnd();
  if (!head) return extra;
  if (!extra) return head;
  const tail = head.match(TEXT_TAIL)?.[0] || '';
  if (tail) head = head.slice(0, -tail.length).trimEnd();
  const closing = openWeights(head);
  if (closing) head = head.replace(/[,，\s]+$/, '') + closing;
  const joined = head ? head + (/[,，.。!！?？]$/.test(head) ? '' : ',') + '\n' + extra : extra;
  return tail ? joined.replace(/[,，\s]+$/, '') + ',\n' + tail.trim() : joined;
}

/** 把部件接回某一版。返回新的正文和角色词，外加每段接到了哪里：
    tagsFrom 是接进正文的部件；characterPrompts[i].added 是接进这个角色的 [{ part, text }]，fresh 表示整个角色都是新增的。 */
export function mergeParts(base, parts) {
  const out = {
    tags: String(base.tags || ''), tagsFrom: [],
    characterPrompts: (base.characterPrompts || []).map(item => ({ ...item, added: [] })),
  };
  const labels = out.characterPrompts.map(item => item.label);
  const count = labels.length;
  for (const part of parts) {
    if (String(part.tags || '').trim()) {
      out.tags = joinPrompt(out.tags, part.tags);
      out.tagsFrom.push(part);
    }
    const map = linkedParent(part) === base ? CHARACTER_MAP[part.id] : null;
    (part.characterPrompts || []).forEach((item, i) => {
      const at = map ? map[i] ?? -1 : labels.indexOf(item.label);
      if (at >= 0 && at < count) {
        const target = out.characterPrompts[at];
        target.prompt = joinPrompt(target.prompt, item.prompt);
        target.added.push({ part, text: String(item.prompt || '').trim(), index: i });
      } else out.characterPrompts.push({ ...item, fresh: part, added: [], index: i });
    });
  }
  return out;
}

/** 接上部件后的整条，当成一份独立快照交给复制和中转站，不冒充原词条。 */
export function withParts(base, parts) {
  if (!parts.length) return base;
  const { tags, characterPrompts } = mergeParts(base, parts);
  return {
    ...base, tags,
    characterPrompts: characterPrompts.map(({ label, prompt, negative }) => ({ label, prompt, negative })),
    title: [memberTitle(base), ...parts.map(titleOf)].join(' + '),
    relayKey: `${relayKeyFor(base)}:with:${parts.map(part => part.id).join('+')}`,
  };
}
