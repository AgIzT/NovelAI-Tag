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
function validRates(rates) {
  ensure(Array.isArray(rates) && rates.length===2 && rates.every(n=>Number.isFinite(n) && n>0 && n<=1000),
    '输入和输出单价都要大于 0，且不超过 1000 美元');
  return [...rates];
}

export function directoryFor(role, rows) {
  ensure(Array.isArray(rows) && rows.length <= 24, '渠道清单格式不正确');
  const used = new Set();
  return rows.map(row => {
    keys(row, ['id','name','revision','pool','scopes','seed','defaults','models','priced','quotes','family','policy','linked','compatible']);
    const id = identifier(row.id);
    ensure(id.startsWith(role + '-') && !used.has(id), '渠道归属不符或重复');
    used.add(id);
    const scopes = subset(row.scopes, ROLE_TASKS[role]);
    const family = row.family;
    const compatible=role==='translate' && row.compatible===true;
    ensure(['gemini','gpt','other'].includes(family) && (role !== 'translate' || compatible || family==='gemini'), '模型类型与服务不符');
    ensure(row.compatible===undefined||compatible,'只有翻译服务可以声明兼容接口');
    ensure(!scopes.includes('adult') || family !== 'gemini', '专用看图渠道不允许使用 Gemini');
    keys(row.seed, ['code','effort']);
    const seed = setting(row.seed.code, row.seed.effort);
    const defaults = subset(row.defaults, scopes);
    ensure(Array.isArray(row.models) && row.models.length <= 80, '型号列表太长');
    const models = [...new Set([seed.code, ...row.models.map(modelCode)])];
    const priced = row.priced===undefined ? null : subset(row.priced,models);
    const extra=compatible?{compatible:true}:{};
    // 新版翻译服务上报默认价。旧服务只上报已计价的型号，仍可沿用原配置。
    if(row.quotes!==undefined){
      ensure(role==='translate' && priced && Array.isArray(row.quotes) && row.quotes.length===priced.length,'渠道报价不完整');
      extra.quotes=row.quotes.map((q,i)=>{
        ensure(Array.isArray(q) && q[0]===priced[i],'渠道报价型号不匹配');
        return [q[0],...validRates(q.slice(1))];
      });
    }
    if(row.linked!==undefined){
      const linked=identifier(row.linked);
      ensure(compatible && linked.startsWith('review-') && !used.has(linked) && !defaults.length && priced!==null,
        '复用渠道的来源或计价无效');
      used.add(linked);
      extra.linked=linked;
    }
    return { ...extra,id, name:label(row.name), revision:identifier(row.revision), policy:identifier(row.policy),
      pool:label(row.pool), scopes, seed, defaults, models, priced, family, role };
  });
}

// 只有翻译服务明确登记且版本相同的中转才能复用。管理员看到一个渠道、一个模型 ID。
export function sharedChannels(rows) {
  const linked=new Map(rows.filter(c=>c.linked).map(c=>[c.linked,c]));
  return rows.filter(c=>!c.linked).map(c=>{
    const peer=linked.get(c.id);
    return c.role==='review' && peer && peer.revision===c.revision && c.scopes.includes('review')
      ? {...c,translation:peer} : c;
  });
}
export function channelFor(channel,purpose) {
  return ROLE_TASKS.translate.includes(purpose) && channel?.role==='review' ? channel.translation : channel;
}
export function modelFor(input, channels) {
  keys(input, ['id','label','channel','code','effort','enabled']);
  const channel = channels.find(c => c.id === input.channel);
  ensure(channel, '渠道已变更，请刷新后核对', 409);
  ensure(typeof input.enabled === 'boolean', '请指定启用状态');
  const spec = setting(input.code, input.effort);
  ensure(channel.role !== 'translate' || channel.compatible || /^gemini-/i.test(spec.code), 'Google 官方渠道只支持 Gemini 型号');
  return { id:identifier(input.id), label:label(input.label), channel:channel.id, ...spec, enabled:input.enabled };
}
export function supports(channel, model, purpose) {
  const c=channelFor(channel,purpose);
  return !!c && model.enabled && (purpose === 'text' || (c.scopes.includes(purpose)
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
  keys(value, ['models','order','prices']);
  ensure(Array.isArray(value.models) && value.models.length <= 64, '最多配置 64 个模型');
  const models = value.models.map(m => modelFor(m, channels));
  for (const key of [m => m.id, m => m.label, m => JSON.stringify([m.channel,m.code,m.effort])]) {
    ensure(new Set(models.map(key)).size === models.length, '模型标识、名称或渠道参数组合重复');
  }
  keys(value.order, TASKS);
  const order = {};
  for (const purpose of TASKS) {
    const allowed = models.filter(m => supports(channels.find(c => c.id === m.channel), m, purpose)).map(m => m.id);
    // 管理员只维护绘集翻译一行。兼容执行器的两个用途编号，校验和下发同一份可见顺序。
    order[purpose] = subset(value.order[purpose === 'tags' ? 'sentence' : purpose], allowed, 12);
  }
  const prices=value.prices===undefined?[]:value.prices;
  ensure(Array.isArray(prices) && prices.length<=models.length,'翻译单价清单无效');
  const seen=new Set();
  const normalized=prices.map(p=>{
    keys(p,['channel','revision','code','rates']);
    const m=models.find(m=>priceMatches(p,m,channels));
    ensure(m,'型号或渠道已变化，请重新核对单价',409);
    const c=channelFor(channels.find(c=>c.id===m.channel),'sentence');
    ensure(c.quotes,'翻译服务更新后才能保存单价',409);
    const key=JSON.stringify([c.id,m.code]);
    ensure(!seen.has(key),'同一渠道的同一型号只能设置一份翻译单价');
    seen.add(key);
    return {channel:c.id,revision:c.revision,code:m.code,rates:validRates(p.rates)};
  });
  return { models, order, ...(normalized.length?{prices:normalized}:{}) };
}

function priceMatches(p,m,channels) {
  const c=channelFor(channels.find(c=>c.id===m.channel),'sentence');
  return c?.role==='translate' && c.id===p.channel && c.revision===p.revision && p.code===m.code;
}

// 未接管的服务继续使用它自己上报的顺序。另一个服务迟到或初次上线也能独立导入。
export function roleConfig(cfg, role) {
  return { models:cfg.models.filter(m => m.channel.startsWith(role + '-')),
    order:Object.fromEntries(ROLE_TASKS[role].map(k => [k, cfg.order[k]])) };
}
// 共享模型归审核目录管理，只投递给实际选用了它的翻译任务。对翻译进程使用它自己的渠道 ID。
export function serviceConfig(cfg,role,channels=null) {
  const part=roleConfig(cfg,role);
  if(role==='translate'){
    const used=new Set(Object.values(part.order).flat());
    for(const m of cfg.models){
      if(!used.has(m.id))continue;
      const shared=m.channel.startsWith('review-');
      if(!channels){if(shared)part.models.push(m);continue;}
      const peer=channelFor(channels.find(c=>c.id===m.channel),'sentence');
      ensure(peer,'该中转尚未开放给翻译或凭据已更新',409);
      const rates=cfg.prices?.find(p=>priceMatches(p,m,channels))?.rates;
      // 由生效版本决定计费方式，执行器不能临时把已计价请求切成仅记用量。
      const tokenOnly=!rates && peer.priced && !peer.priced.includes(m.code);
      const spec={...m,channel:peer.id,...(rates?{rates}:tokenOnly?{tokenOnly:true}:{})};
      if(shared)part.models.push(spec);
      else if(rates || tokenOnly)part.models[part.models.findIndex(x=>x.id===m.id)]=spec;
    }
  }
  return part;
}
export function effectiveConfig(active, channels) {
  const out = emptyConfig();
  const defaults = defaultsFor(channels);
  for (const role of ROLES) {
    const part = roleConfig(active?.managed.includes(role) ? active.config : defaults, role);
    out.models.push(...part.models);
    Object.assign(out.order, part.order);
  }
  // 一个共享模型原先来自未接管的审核目录。若渠道被移除，保留旧行供管理员明确移出。
  const used=new Set(Object.values(out.order).flat());
  for(const m of active?.config.models || []){
    if(used.has(m.id)&&!out.models.some(x=>x.id===m.id))out.models.push(m);
  }
  const prices=active?.config.prices?.filter(p=>out.models.some(m=>priceMatches(p,m,channels)));
  if(prices?.length)out.prices=prices;
  return out;
}
