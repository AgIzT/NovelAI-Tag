// 构建、--check 和合并脚本检查共用。只依赖 Node 内置模块。
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const source = resolve(import.meta.dirname, '../submissions-ui/src');
const valid = {
  entry: /^(?:[a-z][a-z0-9-]*\/)*entry\.js$/,
  file: /^[a-z][a-z0-9-]*\.js$/,
  mount: /^mount[A-Z][A-Za-z0-9]*$/,
  chunk: /^[a-z][a-z0-9-]*$/,
};

export function readPanels(registry = join(import.meta.dirname, 'panels.json'), dir = source) {
  const data = JSON.parse(readFileSync(registry, 'utf8'));
  if (data?.runtime !== 'vue-runtime.js' || !Array.isArray(data.panels) || !data.panels.length) {
    throw Error('panels.json 缺少共享运行时或面板清单');
  }
  const entries = new Set(readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(item => item.isFile() && item.name === 'entry.js')
    .map(item => relative(dir, join(item.parentPath, item.name)).replaceAll('\\', '/')));
  const seen = { entry: new Set(), file: new Set([data.runtime]), mount: new Set(), chunk: new Set(['vue-runtime']) };
  for (const panel of data.panels) {
    if (typeof panel?.offline !== 'boolean' || Object.keys(panel).some(key => key !== 'offline' && !Object.hasOwn(valid, key))) {
      throw Error('panels.json 每个面板都要明确 offline，且只可填写已知字段');
    }
    for (const [field, pattern] of Object.entries(valid)) {
      const value = field === 'chunk' && !Object.hasOwn(panel, field) ? panel.file.slice(0, -3) : panel[field];
      if (typeof value !== 'string' || !pattern.test(value)) throw Error(`panels.json 的 ${field} 无效：${value}`);
      if (seen[field].has(value)) throw Error(`panels.json 的 ${field} 重复：${value}`);
      seen[field].add(value);
    }
    if (!entries.delete(panel.entry)) throw Error('面板入口不存在或不在源码目录内：' + panel.entry);
  }
  if (entries.size) throw Error('panels.json 未登记入口：' + [...entries].join('、'));
  return data;
}
