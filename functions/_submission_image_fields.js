import { cleanLine, err, imagePromptFields, LIMITS, normImageParams } from './_lib.js';
import { LOCAL_UNKNOWN, isKnownModel } from '../site/assets/community/constants.js';

export const invalidRoles = roles => roles != null && (!Array.isArray(roles) || roles.length > 12 || roles.some(item =>
    !item || typeof item !== 'object' || String(item.prompt || '').length > LIMITS.prompt || String(item.negative || '').length > LIMITS.negative));

// 服务端亲自解析文本块/EXIF（image.parsed），命中即为已验证参数；逐图提示词以作者填的为准，没填用读到的。
// 模型相反：图里认得出就以图为准，读不到或只认出是本地出图时才用作者选的。
export function applyParams(image, own, i) {
  const parsed = image.parsed;
  if (parsed) {
    image.params = {
      source: cleanLine(parsed.source, 20) || 'PNG',
      via: parsed.via,
      verified: true,
      ...(parsed.derived && { derived: parsed.derived }),
    };
  } else if (image.origExt) {
    // 服务端没读到 → 只接受客户端的隐写声明（text/exif 声明服务端读不到即视为无效）
    const claim = normImageParams(own.params);
    if (claim && claim.via === 'stealth') {
      image.params = { source: claim.source, via: claim.via, verified: false, ...(claim.derived && { derived: claim.derived }) };
    }
  }
  if (String(own.rawTag ?? parsed?.prompt ?? '').length > LIMITS.prompt
      || String(own.negative ?? parsed?.negative ?? '').length > LIMITS.negative
      || invalidRoles(own.characterPrompts ?? parsed?.characterPrompts)) {
    return err('第 ' + (i + 1) + ' 张逐图提示词超出长度或角色数上限，请调整后重试');
  }
  const { model, checkpoint, modelBy, ...declared } = imagePromptFields(own);
  Object.assign(image, declared);
  if (parsed) {
    Object.assign(image, imagePromptFields({
      rawTag: declared.rawTag ?? parsed.prompt, negative: declared.negative ?? parsed.negative,
      characterPrompts: declared.characterPrompts ?? parsed.characterPrompts ?? [],
    }));
  }
  const picked = isKnownModel(model) && model !== LOCAL_UNKNOWN;
  if (parsed?.model && !(parsed.model === LOCAL_UNKNOWN && picked)) {
    Object.assign(image, { model: parsed.model, checkpoint: parsed.checkpoint });
  }
  else if (isKnownModel(model)) {
    // 隐写参数只有浏览器读得到，模型也跟着它走；其余都算作者自己选的。
    const read = image.params?.via === 'stealth' && !modelBy;
    Object.assign(image, read ? { model, checkpoint } : { model, modelBy: 'author' });
  }
  return null;
}
