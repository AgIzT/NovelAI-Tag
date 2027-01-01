import { sensitiveHint } from '../community/compose-core.js';
import { moderationSignals } from './moderation.js';

export function reviewSignals(item) {
  const images = Array.isArray(item.images) ? item.images : [];
  const badges = moderationSignals(item);
  if (item.styleOriginal) badges.push({text:'站内原配方 · 仅作返图', tone:''});
  const verified = images.filter(image => image.params?.verified).length;
  if (verified) badges.push({text:'已验证原图参数 ' + verified + '/' + images.length, tone:'green'});
  if (images.some(image => image.params && !image.params.verified && !image.params.tampered)) badges.push({text:'原图参数待复检',tone:''});
  if (images.some(image => image.params?.tampered)) badges.push({text:'原图被改动',tone:'red'});
  if (sensitiveHint(item.prompt, item.characterPrompts || []) ||
      images.some(image => sensitiveHint(image.rawTag, image.characterPrompts || []))) badges.push({text:'提示词命中敏感词',tone:'red'});
  if (item.duplicateImages?.length) {
    for (const match of item.duplicateImages) badges.push({text:'图 ' + (match.index + 1) + ' 有相同文件 · ' + match.ids.join('、'),tone:'red'});
  } else if (images.length && images.every(image => image.hashChecked) && Array.isArray(item.duplicateImages)) {
    badges.push({text:'当前比对范围内未发现相同文件', tone:''});
  }
  return badges;
}
