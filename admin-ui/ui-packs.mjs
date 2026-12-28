// 界面译文随程序冻结。只处理登记过的文件，保持 --check 不依赖 node_modules。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const slots = s => (s.match(/\{[a-zA-Z0-9]+\}/g) || []).sort().join(',');
export function uiPacks(assets) {
  const files = {}, ui = {};
  for (const group of ['base', 'help', 'account', 'compose', 'mine', 'relay', 'hub', 'tools', 'backup', 'library', 'blocking', 'events', 'report']) {
    const raw = readFileSync(join(assets, 'ui-locales/ko', group + '.json'), 'utf8');
    const dict = JSON.parse(raw);
    if (!Object.keys(dict).length || Array.isArray(dict) || raw.trim().replaceAll('\r\n', '\n') !== JSON.stringify(dict, null, 2))
      throw Error('检查重复译文键和 JSON 缩进：' + group);
    for (const [key, value] of Object.entries(dict)) {
      if (!key.trim() || key === '_ui' || typeof value !== 'string' || !value.trim()
          || /[<>&"]/.test(value) || slots(key) !== slots(value)) throw Error('检查韩语译文：' + key);
    }
    // 与编辑顺序解耦，同键相邻压缩并稳定文件指纹。
    const ordered = Object.fromEntries(Object.keys(dict).sort().map(k => [k,dict[k]]));
    const body = JSON.stringify({ _ui: group + ':' + Object.keys(dict).length, ...ordered }) + '\n';
    const hash = createHash('sha256').update(body).digest('hex').slice(0, 8);
    ui[group] = 'ui-ko-' + group + '-' + hash + '.json';
    files[ui[group]] = body;
  }
  return { files, ui };
}
