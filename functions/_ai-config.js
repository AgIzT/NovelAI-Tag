// 两个执行进程都只能引用自己登记的渠道。网页不能指定请求目的地、密钥、任意参数或测试提示词。
export const ROLE_TASKS = { review: ['review', 'adult', 'edit'], translate: ['tags', 'sentence'] };
export const TASKS = Object.values(ROLE_TASKS).flat();
export const ROLES = Object.keys(ROLE_TASKS);
const EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh'];
const SAFE_NAME = /^[\p{L}\p{N} _.+·()（）-]{1,40}$/u;
const MODEL_CODE = /^[A-Za-z0-9][a-zA-Z0-9_.:/@+-]{0,79}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const secretLike = /(?:^|[^a-z0-9])(?:sk-|aiza|bearer\s|api[_-]?key)|:\/\/|\.\./i;

export function ensure(test, message, status = 400) {
  if (!test) throw Object.assign(new Error(message), { status, aiError: true });
}

export function identifier(v) {
  ensure(typeof v === 'string' && ID.test(v) && !secretLike.test(v), '标识格式不正确');
  return v;
}
export function modelCode(v) {
  ensure(typeof v === 'string' && MODEL_CODE.test(v) && !secretLike.test(v), '只填写服务商的模型 ID，不能填写网址或密钥');
  return v;
}
function label(v) {
  ensure(typeof v === 'string' && SAFE_NAME.test(v) && v.trim() && !secretLike.test(v), '名称只支持文字、数字、空格及常用连接符');
  return v.trim();
}
function keys(value, allowed) {
  ensure(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => allowed.includes(k)), '包含不支持的配置字段');
}
function subset(value, options, max = options.length) {
  ensure(Array.isArray(value) && value.length <= max && new Set(value).size === value.length &&
    value.every(item => options.includes(item)), '存在重复、未知或不适用的选项');
  return [...value];
}
function setting(code, effort) {
  ensure(EFFORTS.includes(effort), '思考强度不受支持');
  return { code: modelCode(code), effort };
}

export function directoryFor(role, rows) {
  ensure(Array.isArray(rows) && rows.length <= 24, '渠道清单格式不正确');
  const used = new Set();
  return rows.map(row => {
    keys(row, ['id','name','revision','pool','scopes','seed','defaults','models','priced','family','policy']);
    const id = identifier(row.id);
    ensure(id.startsWith(role + '-') && !used.has(id), '渠道归属不符或重复');
    used.add(id);
    const scopes = subset(row.scopes, ROLE_TASKS[role]);
    const family = row.family;
    ensure(['gemini','gpt','other'].includes(family) && (role !== 'translate' || family === 'gemini'), '模型类型与服务不符');
    ensure(!scopes.includes('adult') || family !== 'gemini', '专用看图渠道不允许使用 Gemini');
    keys(row.seed, ['code','effort']);
    const seed = setting(row.seed.code, row.seed.effort);
    const defaults = subset(row.defaults, scopes);
    ensure(Array.isArray(row.models) && row.models.length <= 80, '型号列表太长');
    const models = [...new Set([seed.code, ...row.models.map(modelCode)])];
    const priced = row.priced===undefined ? null : subset(row.priced,models);
    return { id, name:label(row.name), revision:identifier(row.revision), policy:identifier(row.policy),
      pool:label(row.pool), scopes, seed, defaults, models, priced, family, role };
  });
}

export function modelFor(input, channels) {
  keys(input, ['id','label','channel','code','effort','enabled']);
  const channel = channels.find(c => c.id === input.channel);
  ensure(channel, '渠道已变更，请刷新后核对', 409);
  ensure(typeof input.enabled === 'boolean', '请指定启用状态');
  const spec = setting(input.code, input.effort);
  ensure(channel.role !== 'translate' || /gemini/i.test(spec.code), '翻译只支持 Gemini 型号');
  return { id:identifier(input.id), label:label(input.label), channel:channel.id, ...spec, enabled:input.enabled };
}
export function supports(channel, model, purpose) {
  return !!channel && model.enabled && (purpose === 'text' || (channel.scopes.includes(purpose)
    && !(purpose === 'adult' && /gemini/i.test(model.code))));
}
export const fingerprint = (m, c) => JSON.stringify([c.id, c.revision, c.policy, m.code, m.effort]);
export const inherited = (m, c, key) => c.defaults.includes(key) && c.seed.code === m.code && c.seed.effort === m.effort;
export const emptyConfig = () => ({ models: [], order: Object.fromEntries(TASKS.map(key => [key, []])) });

export function defaultsFor(channels) {
  const cfg = emptyConfig();
  for (const c of channels) {
    const model = { id:c.id, label:c.name, channel:c.id, ...c.seed, enabled:true };
    cfg.models.push(model);
    for (const key of c.defaults) cfg.order[key].push(model.id);
  }
  return cfg;
}

export function parseConfig(value, channels) {
  keys(value, ['models','order']);
  ensure(Array.isArray(value.models) && value.models.length <= 64, '最多配置 64 个模型');
  const models = value.models.map(m => modelFor(m, channels));
  for (const key of [m => m.id, m => m.label, m => JSON.stringify([m.channel,m.code,m.effort])]) {
    ensure(new Set(models.map(key)).size === models.length, '模型标识、名称或渠道参数组合重复');
  }
  keys(value.order, TASKS);
  const order = {};
  for (const purpose of TASKS) {
    const allowed = models.filter(m => supports(channels.find(c => c.id === m.channel), m, purpose)).map(m => m.id);
    order[purpose] = subset(value.order[purpose], allowed, 12);
  }
  return { models, order };
}

// 未接管的服务继续使用它自己上报的顺序。另一个服务迟到或初次上线也能独立导入。
export function roleConfig(cfg, role) {
  return { models:cfg.models.filter(m => m.channel.startsWith(role + '-')),
    order:Object.fromEntries(ROLE_TASKS[role].map(k => [k, cfg.order[k]])) };
}
export function effectiveConfig(active, channels) {
  const out = emptyConfig();
  const defaults = defaultsFor(channels);
  for (const role of ROLES) {
    const part = roleConfig(active?.managed.includes(role) ? active.config : defaults, role);
    out.models.push(...part.models);
    Object.assign(out.order, part.order);
  }
  return out;
}
