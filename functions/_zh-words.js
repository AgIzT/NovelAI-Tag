// 绘集在中文对照里就是一本书。切词、词库、提示词和分批都由翻译服务沿用主站的规则，
// 这里只保存译名和分片，并在发送前把住开关与花费。
import { ensure, identifier, modelCode, channelFor } from './_ai-config.js';
import { WRITABLE, ONLINE_MS, modelState } from './_ai-models.js';
import { logOp } from './_admin-ops.js';

export const ZH_SHARD_KEY = 'community/tag-zh.json';
export const SHARD_LIMIT = 4 * 1024 * 1024;
const MAX_ITEMS = 60;
const MAX_OUTPUT = 8192;
const INPUT_SLACK = 3000;    // 单次输入比发出的字数多出这么多，就是渠道计量异常
const BAD_STREAK = 3;
const LOST_MS = 180000;      // 超过这段时间没有回执，不再占着「同时只发一个」的名额
const REVIEW_MS = 600000;    // 翻译和审核共用渠道，刚投的稿先审
const PAGE = 2000;
const BAD = ['format', 'network', 'timeout', 'server', 'config', 'auth'];
const STATES = ['ok', 'refused', 'limit', ...BAD];
const CONTROL = /[\x00-\x1f\x7f]/;

const settings = db => db.prepare('SELECT * FROM zh_word_settings WHERE singleton=1').first();
const audit = (env, action, summary) => logOp(env, { action, summary, target: 'community-zh', source: 'v2' });
const reviewing = (db, now) => db.prepare(`SELECT 1 FROM submissions WHERE status='pending' AND moderation='' AND withdrawn_at=0
  AND MAX(created_at,updated_at)>? LIMIT 1`).bind(now - REVIEW_MS).first();
// 每日上限按北京时间零点重算
const dayStart = now => Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000;

function whole(value, min, max, message) {
  ensure(Number.isSafeInteger(value) && value >= min && value <= max, message);
  return value;
}
function wordKey(value) {
  ensure(typeof value === 'string' && value && [...value].length <= 300 && value === value.trim().toLowerCase()
    && !CONTROL.test(value), '词的写法不正确');
  return value;
}
function wordZh(value) {
  ensure(typeof value === 'string' && value.length <= 160 && !CONTROL.test(value), '译名太长或含有特殊字符');
  return value.trim();
}

/* ---- 翻译服务 ---- */

async function words(env, input) {
  const after = whole(input.after ?? 0, 0, Number.MAX_SAFE_INTEGER, '读取位置不正确');
  const key = typeof input.key === 'string' ? input.key : '';
  const [config, rows] = await env.COMMUNITY_DB.batch([
    env.COMMUNITY_DB.prepare('SELECT enabled,nsfw,halted FROM zh_word_settings WHERE singleton=1'),
    env.COMMUNITY_DB.prepare(`SELECT key,zh,via,manual,updated_at AS at FROM zh_words
      WHERE updated_at>? OR (updated_at=? AND key>?) ORDER BY updated_at,key LIMIT ${PAGE}`).bind(after, after, key),
  ]);
  const s = config.results[0];
  return { enabled: !!s.enabled && !s.halted, nsfw: !!s.nsfw, words: rows.results, more: rows.results.length === PAGE };
}

// 先登记再发送。登记不下来，服务就不许请求模型。
async function begin(env, input, now) {
  const db = env.COMMUNITY_DB;
  const id = identifier(input.id), modelId = identifier(input.modelId), code = modelCode(input.model);
  const items = whole(input.items, 1, MAX_ITEMS, '一批最多 60 个词');
  const chars = whole(input.chars, 1, 60000, '内容过长');
  const rates = input.rates ?? null;
  ensure(rates === null || (Array.isArray(rates) && rates.length === 2
    && rates.every(n => Number.isFinite(n) && n > 0 && n <= 1000)), '单价格式不正确');
  const s = await settings(db);
  const refuse = reason => ({ granted: false, reason });
  if (!s.enabled) return refuse('off');
  if (s.halted) return refuse('halted');
  const charge = rates ? Math.ceil(chars * rates[0] + MAX_OUTPUT * rates[1])
    : s.price_model === modelId + ':' + code ? s.price : 0;
  if (!charge) return refuse('no_price');
  if (await reviewing(db, now)) return refuse('review');
  const row = await db.prepare(`INSERT OR IGNORE INTO zh_runs(id,created_at,model_id,model_code,items,chars,rates,charge)
    SELECT ?,?,?,?,?,?,?,? WHERE ${WRITABLE}
      AND NOT EXISTS(SELECT 1 FROM zh_runs WHERE state='sent' AND created_at>?)
      AND (SELECT COALESCE(SUM(charge),0) FROM zh_runs WHERE created_at>=?)+?
        <=(SELECT daily_cap FROM zh_word_settings WHERE enabled=1 AND halted='') RETURNING id`)
    .bind(id, now, modelId, code, items, chars, rates ? JSON.stringify(rates) : '', charge,
      now - LOST_MS, dayStart(now), charge).first();
  return row ? { granted: true } : refuse('wait'); // 已到当日上限，或上一次请求还没有回执
}

async function finish(env, input, now) {
  const db = env.COMMUNITY_DB;
  const id = identifier(input.id);
  ensure(STATES.includes(input.state), '结果类型不正确');
  const tokens = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
  const used = tokens(input.input), output = tokens(input.output);
  ensure(Array.isArray(input.words) && input.words.length <= MAX_ITEMS, '译名数量不正确');
  const rows = input.words.map(([key, zh, via]) => {
    ensure(['a', 'empty', 'blocked'].includes(via), '译名来源不正确');
    const text = via === 'a' ? wordZh(zh) : '';
    ensure(via !== 'a' || text, '译名为空');
    return [wordKey(key), text, via];
  });
  const [, saved] = await db.batch([
    db.prepare(`INSERT INTO zh_words(key,zh,via,updated_at)
      SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),? FROM json_each(?)
      WHERE EXISTS(SELECT 1 FROM zh_runs WHERE id=? AND state='sent') AND ${WRITABLE}
      ON CONFLICT(key) DO UPDATE SET zh=excluded.zh,via=excluded.via,updated_at=excluded.updated_at`)
      .bind(now, JSON.stringify(rows), id),
    db.prepare(`UPDATE zh_runs SET state=?,words=?,input=?,output=?,finished_at=?,
      charge=CASE WHEN rates<>'' AND ? IS NOT NULL AND ? IS NOT NULL
        THEN CAST(?*json_extract(rates,'$[0]')+?*json_extract(rates,'$[1]') AS INTEGER) ELSE charge END
      WHERE id=? AND state='sent' AND ${WRITABLE} RETURNING chars`)
      .bind(input.state, rows.filter(r => r[2] === 'a').length, used, output, now, used, output, used, output, id),
  ]);
  const run = saved.results[0];
  if (!run) {
    // 回执丢失后的重投，已经记过就算成功
    ensure(await db.prepare("SELECT 1 FROM zh_runs WHERE id=? AND state<>'sent'").bind(id).first(), '没有登记过这次请求', 409);
    return { id };
  }
  let reason = '';
  if (used > run.chars + INPUT_SLACK) {
    reason = `单次输入异常：发出约 ${run.chars} 字，渠道记了 ${used} token`;
  } else if (BAD.includes(input.state)) {
    const { results } = await db.prepare(`SELECT state FROM zh_runs WHERE state<>'sent' AND created_at>
      (SELECT resumed_at FROM zh_word_settings WHERE singleton=1) ORDER BY created_at DESC LIMIT ?`).bind(BAD_STREAK).all();
    if (results.length === BAD_STREAK && results.every(r => BAD.includes(r.state))) {
      reason = `连续 ${BAD_STREAK} 次没有拿到可用译文`;
    }
  }
  if (reason) {
    await db.prepare(`UPDATE zh_word_settings SET halted=? WHERE halted='' AND ${WRITABLE}`).bind(reason).run();
    await audit(env, 'zh-halt', '绘集翻译自动停下 · ' + reason);
  }
  return { id, halted: reason };
}

async function publish(env, input, now) {
  const stats = {};
  for (const name of ['works', 'translated', 'pending', 'skipped', 'coverage']) {
    stats[name] = whole(input.stats?.[name], 0, 10000000, '统计格式不正确');
  }
  if (input.shard) {
    const { schema, m, d, a } = input.shard;
    ensure(schema === 1 && [m, d, a].every(group => group && typeof group === 'object' && !Array.isArray(group)
      && Object.values(group).every(zh => typeof zh === 'string' && zh)), '分片格式不正确');
    await env.STRINGS_BUCKET.put(ZH_SHARD_KEY, JSON.stringify({ schema, m, d, a }),
      { httpMetadata: { contentType: 'application/json; charset=utf-8' } });
  }
  await env.COMMUNITY_DB.prepare(`UPDATE zh_word_settings SET stats=?,published_at=CASE WHEN ? THEN ? ELSE published_at END
    WHERE singleton=1 AND ${WRITABLE}`).bind(JSON.stringify(stats), Number(!!input.shard), now).run();
  return { published: !!input.shard };
}

const SERVICE = { words, begin, finish, publish };
export async function zhService(env, action, input, now) {
  ensure(Object.hasOwn(SERVICE, action), '未知执行接口', 404);
  return SERVICE[action](env, input, now);
}

/* ---- 网站读取 ---- */

export async function readZhShard(env) {
  // 读不到设置时按「展示」处理，数据库故障不该让已有译名消失
  const hidden = await (async () => (await settings(env.COMMUNITY_DB))?.show_zh === 0)().catch(() => false);
  return hidden ? null : env.STRINGS_BUCKET.get(ZH_SHARD_KEY);
}

/* ---- 管理后台 ---- */

// 计价跟着「模型管理」里排第一的翻译模型走：填过 token 单价按用量算，没填的按每次价格算。
function currentModel(state) {
  const model = state.config.models.find(m => m.id === state.config.order.tags[0]);
  if (!model) return null;
  const peer = channelFor(state.channels.find(c => c.id === model.channel), 'tags');
  const rates = state.config.prices?.find(p => p.channel === peer?.id && p.revision === peer.revision && p.code === model.code)?.rates
    || peer?.quotes?.find(q => q[0] === model.code)?.slice(1) || null;
  return { id: model.id, label: model.label, code: model.code, rates };
}

async function status(env, now) {
  const db = env.COMMUNITY_DB;
  const state = await modelState(db);
  const [config, today, recent, counts] = await db.batch([
    db.prepare('SELECT * FROM zh_word_settings WHERE singleton=1'),
    db.prepare(`SELECT COUNT(*) AS calls,COALESCE(SUM(charge),0) AS spend,COALESCE(SUM(words),0) AS words
      FROM zh_runs WHERE created_at>=?`).bind(dayStart(now)),
    db.prepare('SELECT * FROM zh_runs ORDER BY created_at DESC LIMIT 10'),
    db.prepare("SELECT COUNT(CASE WHEN manual<>'' THEN 1 END) AS manual,COUNT(CASE WHEN via='a' THEN 1 END) AS ai FROM zh_words"),
  ]);
  const s = config.results[0];
  const model = currentModel(state);
  const node = state.nodes.find(n => n.role === 'translate');
  return {
    demo: env.LOCAL_AI_DEMO === true,
    settings: { revision: s.revision, enabled: !!s.enabled, show: !!s.show_zh, nsfw: !!s.nsfw, price: s.price,
      dailyCap: s.daily_cap, priced: !!model && (!!model.rates || (s.price > 0 && s.price_model === model.id + ':' + model.code)) },
    waiting: !!await reviewing(db, now),
    halted: s.halted, stats: JSON.parse(s.stats), publishedAt: s.published_at, model,
    online: !!node && now - node.seenAt < ONLINE_MS,
    today: today.results[0], runs: recent.results, counts: counts.results[0],
  };
}

async function saveSettings(env, input) {
  const db = env.COMMUNITY_DB;
  for (const name of ['enabled', 'show', 'nsfw']) ensure(typeof input[name] === 'boolean', '设置不完整');
  const price = whole(input.price, 0, 10000000, '每次价格应在 0 到 10 美元之间');
  const cap = whole(input.dailyCap, 1, 100000000, '每日上限应大于 0，且不超过 100 美元');
  const model = currentModel(await modelState(db));
  if (input.enabled) {
    ensure(model, '请先在「模型管理」给绘集翻译选一个模型');
    ensure(model.rates || price, '请先填写每次请求的价格');
  }
  const saved = await db.prepare(`UPDATE zh_word_settings SET revision=revision+1,enabled=?,show_zh=?,nsfw=?,price=?,price_model=?,daily_cap=?
    WHERE singleton=1 AND revision=? AND ${WRITABLE} RETURNING revision`)
    .bind(Number(input.enabled), Number(input.show), Number(input.nsfw), price, model ? model.id + ':' + model.code : '',
      cap, whole(input.revision, 1, Number.MAX_SAFE_INTEGER, '设置版本不正确')).first();
  ensure(saved, '设置已在别处改过，请刷新后再保存', 409);
  await audit(env, 'zh-settings', `绘集翻译${input.enabled ? '开启' : '暂停'} · 每日上限 $${cap / 1e6}${input.show ? '' : ' · 不展示'}`);
  return saved;
}

async function resume(env, now) {
  const row = await env.COMMUNITY_DB.prepare(`UPDATE zh_word_settings SET halted='',resumed_at=?
    WHERE halted<>'' AND ${WRITABLE} RETURNING revision`).bind(now).first();
  ensure(row, '现在没有停下，请刷新', 409);
  await audit(env, 'zh-resume', '恢复绘集翻译');
  return row;
}

async function findWords(env, query) {
  const q = String(query || '').trim().toLowerCase().replaceAll('_', ' ').slice(0, 80);
  if (!q) return { items: [] };
  const [object, edited] = await Promise.all([env.STRINGS_BUCKET.get(ZH_SHARD_KEY),
    env.COMMUNITY_DB.prepare("SELECT key,manual FROM zh_words WHERE manual<>''").all()]);
  const shard = object ? await object.json() : {};
  const found = new Map();
  for (const via of ['a', 'd', 'm']) {
    for (const [key, zh] of Object.entries(shard[via] || {})) found.set(key, { key, zh, via });
  }
  // 刚改的名字还没重新生成分片，也要立刻查得到
  for (const { key, manual } of edited.results) found.set(key, { key, zh: manual, via: 'm', edited: true });
  return { items: [...found.values()].filter(w => w.key.includes(q) || w.zh.toLowerCase().includes(q))
    .sort((a, b) => (b.key === q) - (a.key === q) || a.key.length - b.key.length).slice(0, 50) };
}

async function saveWord(env, input, now) {
  const key = wordKey(input.key), zh = wordZh(input.zh ?? '');
  await env.COMMUNITY_DB.prepare(`INSERT INTO zh_words(key,manual,updated_at) SELECT ?,?,? WHERE ${WRITABLE}
    ON CONFLICT(key) DO UPDATE SET manual=excluded.manual,updated_at=excluded.updated_at`).bind(key, zh, now).run();
  await audit(env, 'zh-word', zh ? `改译名 · ${key} → ${zh}` : `恢复自动译名 · ${key}`);
  return { key, zh };
}

export async function adminTranslations(env, route, input, params) {
  const now = Date.now();
  if (input === null) {
    if (route === 'translations') return status(env, now);
    if (route === 'translations/words') return findWords(env, params?.get('q'));
  } else {
    if (route === 'translations/settings') return saveSettings(env, input);
    if (route === 'translations/resume') return resume(env, now);
    if (route === 'translations/word') return saveWord(env, input, now);
  }
  return ensure(false, '未知的翻译管理接口', 404);
}
