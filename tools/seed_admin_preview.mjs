// 给本机预览 houtai（wrangler pages dev，见工作区 .claude/launch.json）灌一套合成的后台演示数据：
// 各状态投稿（代码画的 PNG）、八档进度的反馈、几个账号（含注销中）、已关联与未关联的稿、生日留言、喜欢、机审心跳、征集话题。
// 最后把存储开关拨到 d1，新后台才能用。全部是编出来的数据，不读任何正式数据。
//
// 只连本机：getPlatformProxy 的 remoteBindings 写死为 false，数据写进 worktree 的 .wrangler/state（pages dev 的 --persist-to）。
// 先停掉 houtai 再跑（两个进程同时开同一份本地库会互相锁）；已有数据时要加 --reset 清空后重灌。
//
// 用法：node tools/seed_admin_preview.mjs [--reset]
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';

import { importStatements, setStoreMode } from '../functions/_store.js';
import { rebuildCommunity } from '../functions/_lib.js';
import { emailHash, maskEmail } from '../functions/_account.js';
import { wishWindow } from '../functions/_birthday_wishes.js';
import { MODERATION_SETTINGS_KEY, MODERATION_HEARTBEAT_KEY } from '../functions/_community-moderation.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE = resolve(REPO, '..');
const PERSIST = join(REPO, '.wrangler', 'state', 'v3');
const PORT = 8821;
const H = 3600e3;
const D = 24 * H;

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function wranglerDir() {
  if (process.env.WRANGLER_PATH) return process.env.WRANGLER_PATH;
  const root = join(WORKSPACE, '.npm-cache', '_npx');
  const found = [];
  for (const name of existsSync(root) ? await readdir(root) : []) {
    const pkg = join(root, name, 'node_modules', 'wrangler', 'package.json');
    if (existsSync(pkg)) found.push({ dir: dirname(pkg), version: JSON.parse(await readFile(pkg, 'utf8')).version });
  }
  found.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  if (!found.length) fail('没找到 wrangler；先启动一次 houtai，或设 WRANGLER_PATH 指向 node_modules/wrangler');
  return found[0].dir;
}

async function devVars() {
  const file = join(REPO, '.dev.vars');
  if (!existsSync(file)) fail('worktree 里没有 .dev.vars；先按后台预览说明建好再跑');
  const vars = {};
  for (const line of (await readFile(file, 'utf8')).split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) vars[match[1]] = match[2];
  }
  return vars;
}

async function serverRunning() {
  try {
    await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch { return false; }
}

/* ---- 代码画的 PNG：竖向渐变，可带 NovelAI 式文本块（隐写复检要用） ---- */

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([length, body, crc]);
}

function hsl(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = n => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

function png(width, height, hue, text = {}) {
  const top = hsl(hue, 0.62, 0.78);
  const bottom = hsl((hue + 40) % 360, 0.52, 0.55);
  const row = Buffer.alloc(1 + width * 3);
  const rows = [];
  for (let y = 0; y < height; y++) {
    const t = y / (height - 1);
    for (let x = 0; x < width; x++) {
      const shade = 1 - 0.12 * (x / width);
      for (let c = 0; c < 3; c++) row[1 + x * 3 + c] = Math.round((top[c] * (1 - t) + bottom[c] * t) * shade);
    }
    rows.push(Buffer.from(row));
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const texts = Object.entries(text).map(([key, value]) => chunk('tEXt', Buffer.from(`${key}\0${value}`, 'latin1')));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), ...texts,
    chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

/* ---- 演示数据 ---- */

const P1 = '1girl, solo, silver hair, long hair, transparent umbrella, rain, neon lights, night city, reflective puddles, looking back, cinematic lighting, depth of field';
const N1 = 'lowres, bad anatomy, bad hands, text, watermark, blurry, jpeg artifacts';
const HASH = n => n.toString(16).padStart(2, '0').repeat(32);

let counter = 0;
const uuid = () => `5eed${String(++counter).padStart(4, '0')}-0000-4000-8000-${String(counter).padStart(12, '0')}`;

function submissions(now) {
  const mod = (decision, reason = '') => ({ decision, rejectCode: decision === 'reject' ? 'mismatch' : '', reasons: reason ? [reason] : [],
    images: [], suggestedCategory: '', model: 'demo-model', policy: 'v2', digest: '', mode: 'shadow', checkedAt: now - 30 * 60e3 });
  const list = [];
  const add = (status, fields) => {
    const id = uuid();
    list.push({ id, status, ...fields });
    return id;
  };
  const ids = {};
  ids.rain = add('pending', { title: '雨夜霓虹街角', submitter: '青柠', category: ['画风'], tags: ['雨夜光影'], createdAt: now - 2 * H,
    prompt: P1, negative: N1, comment: '第二张换了光源方向。', imgs: [[250], [290]], moderation: mod('hold', '第 2 张右下角有文字，可能是水印') });
  ids.kimono = add('pending', { title: '樱花和服', submitter: '小鱼干', category: ['服装'], createdAt: now - 5 * H, ownerDigest: 'c'.repeat(64),
    prompt: '1girl, kimono, cherry blossoms, falling petals, holding fan, smile, upper body, soft lighting', negative: N1,
    imgs: [[340, { stealth: true }]], moderation: mod('approve') });
  ids.cyber = add('pending', { title: '赛博猫耳少女', submitter: '', category: ['人物'], createdAt: now - 7 * H,
    prompt: '1girl, cat ears, cyberpunk, glowing eyes, hoodie, city background', negative: N1, imgs: [[190]],
    moderation: mod('reject', '提示词写的是城市背景，图里是纯色背景') });
  ids.beach = add('pending', { title: '海边日落剪影', submitter: 'Kiri', category: ['场景'], createdAt: now - 9 * H, comment: '横图。',
    prompt: 'scenery, sunset, beach, silhouette, 2girls, holding hands, wide shot, lens flare', negative: N1, imgs: [[20, { landscape: true }]],
    moderation: mod('approve') });
  ids.pose = add('pending', { title: '回眸构图练习', submitter: '阿七', category: ['构图'], createdAt: now - 11 * H, ownerDigest: 'd'.repeat(64),
    prompt: '1girl, from behind, looking back, over shoulder, dutch angle, wind, school uniform', negative: N1, imgs: [[210]] });
  ids.armor = add('pending', { title: '骑士铠甲三视图', submitter: '铁匠', category: ['服装'], createdAt: now - 20 * H,
    prompt: 'knight, full armor, silver armor, cape, multiple views, reference sheet, white background', negative: N1,
    imgs: [[215, { hash: HASH(1) }], [225], [235]], moderation: mod('approve') });
  ids.run = add('pending', { title: '奔跑动作', submitter: '跑跑', category: ['动作'], createdAt: now - 26 * H, nsfw: true,
    prompt: '1boy, running, motion blur, dynamic pose, sportswear, track field', negative: N1, imgs: [[120, { protected: true }]],
    moderation: mod('hold', '手部有点乱，拿不准算不算瑕疵') });
  ids.cat = add('pending', { title: '随手一张', submitter: '路人甲', category: ['随手分享'], createdAt: now - 30 * H,
    prompt: 'cat, sleeping, window, sunlight, cozy room', negative: '', imgs: [[160, { square: true }]], moderation: mod('approve') });

  ids.knight = add('approved', { title: '银甲骑士', submitter: '铁匠', category: ['服装'], createdAt: now - 40 * D, featured: true, featuredAt: now - 30 * D,
    prompt: 'knight, silver armor', negative: N1, imgs: [[220, { hash: HASH(1) }]], publishedAt: now - 39 * D, firstPublishedAt: now - 39 * D });
  ids.alley = add('approved', { title: '雨巷油纸伞', submitter: '青柠', category: ['场景'], createdAt: now - 143 * D, featured: true,
    prompt: 'rain, alley, oil-paper umbrella, hanfu', negative: N1, imgs: [[200]], publishedAt: now - 140 * D });
  ids.library = add('approved', { title: '星空下的图书馆', submitter: '青柠', authorUrl: 'https://example.com/qingning', category: ['场景'],
    createdAt: now - 124 * D, nominate: true, prompt: 'library, starry sky, glass ceiling', negative: N1, imgs: [[240, { landscape: true }]],
    publishedAt: now - 120 * D, refEntry: { codexId: 'suozhang', entryId: 'demo-entry', title: '图书馆' } });
  ids.yukata = add('approved', { title: '夏日祭浴衣', submitter: '小鱼干', category: ['服装'], createdAt: now - 20 * H, ownerDigest: 'e'.repeat(64),
    prompt: 'yukata, summer festival, fireworks', negative: N1, imgs: [[10]], publishedAt: now - 18 * H, firstPublishedAt: now - 18 * H });
  ids.market = add('approved', { title: '赛博朋克夜市', submitter: 'Kiri', category: ['画风'], createdAt: now - 96 * D, nominate: true,
    prompt: 'cyberpunk, night market, neon', negative: N1, imgs: [[300]], publishedAt: now - 90 * D });
  ids.impasto = add('approved', { title: '厚涂少女', submitter: '油彩', category: ['画风'], createdAt: now - 12 * D,
    prompt: 'impasto, oil painting, portrait', negative: N1, imgs: [[30]], publishedAt: now - 11 * D });
  ids.anon = add('approved', { title: '黄昏车站', submitter: '', category: ['场景'], createdAt: now - 60 * D, anonymizedAt: now - 3 * D,
    prompt: 'train station, dusk, empty platform', negative: N1, imgs: [[45]], publishedAt: now - 58 * D });
  ids.oldTest = add('hidden', { title: '旧版画风测试', submitter: '油彩', category: ['画风'], createdAt: now - 60 * D, adminNote: '作者要求先下架',
    prompt: 'test', negative: '', imgs: [[60]], hiddenAt: now - 2 * D, publishedAt: now - 59 * D });
  ids.untitled = add('rejected', { title: '无题', submitter: '', category: ['随手分享'], createdAt: now - 2 * D, publicReason: '请补全提示词后重投',
    prompt: 'girl', negative: '', imgs: [[0]], moderation: mod('reject', '提示词过短'), rejectedAt: now - 2 * D });
  ids.water = add('rejected', { title: '水彩小镇', submitter: '画画的', category: ['场景'], createdAt: now - 5 * D, publicReason: '重复投稿',
    prompt: 'watercolor, town', negative: '', imgs: [[90, { landscape: true }]], rejectedAt: now - 5 * D });
  ids.trash = add('deleted', { title: '测试投稿', submitter: '', category: ['随手分享'], createdAt: now - 20 * D, previousStatus: 'pending',
    prompt: 'test', negative: '', imgs: [[270]], deletedAt: now - 19 * D });
  return { list, ids };
}

function imagesFor(item, imgs) {
  return imgs.map(([hue, options = {}], index) => {
    const [width, height] = options.landscape ? [1216, 832] : options.square ? [1024, 1024] : [832, 1216];
    const folder = options.protected ? 'protected-img' : 'img';
    const image = { key: `community/${folder}/${item.id}/${index}.png`, width, height, hue, options };
    if (options.stealth) {
      image.origKey = `community/${folder}/${item.id}/${index}.orig.png`;
      image.params = { source: 'NovelAI', via: 'stealth', verified: false };
      image.model = 'NAI Diffusion V4.5';
    } else if (index === 0 && item.prompt.length > 10) {
      image.params = { source: 'NovelAI', via: 'text', verified: true };
      image.model = 'NAI Diffusion V4.5';
    }
    image.contentHash = options.hash || HASH(40 + counter++ % 200);
    return image;
  });
}

const PROGRESS = ['unread', 'accepted', 'investigating', 'in_progress', 'verifying', 'deferred', 'completed', 'declined'];
const STATUS_OF = { completed: 'resolved', declined: 'ignored' };

function feedback(now) {
  const rows = [
    ['site_bug', '手机上打开共创广场，投稿按钮被底部的导航挡住了一半，点不到。', 'investigating', 3 * H, {}, { page: { url: 'https://novelai.quicktagcloud.com/?c=community' } }],
    ['card_content', '这条的正向提示词少了一个右括号，复制出去 NAI 报错。', 'unread', 6 * H, { contact: 'reader-a7@example.com' },
      { codex: { id: 'suozhang', title: '所长法典' }, entry: { id: 'demo-entry', title: '旗袍', path: ['服装', '中式'] } }],
    ['image_error', '配图里是白天，词条写的是夜景。', 'accepted', 1 * D, {}, { codex: { id: 'qianteng', title: '千藤法典' }, entry: { id: 'demo-night', title: '月下庭院', path: ['场景', '夜晚'] } }],
    ['copy_error', '复制出来的角色提示词顺序和卡片上显示的反了。', 'unread', 2 * D, {}, { codex: { id: 'suozhang', title: '所长法典' }, entry: { id: 'demo-two', title: '双人构图', path: ['构图', '多人'] } }],
    ['suggestion', '收藏夹能不能按画师分组？现在收藏多了很难找。', 'deferred', 6 * D, { adminReply: '记下了，等收藏夹下次改版一起做。', publicVisible: true }, {}],
    ['site_bug', '深色模式下搜索框的字看不清。', 'completed', 9 * D, { adminReply: '已修复，刷新页面即可。', publicVisible: true }, {}],
    ['suggestion', '希望加一个随机抽词条的按钮。', 'declined', 12 * D, { adminReply: '和今日画师重复，先不加。', publicVisible: true }, {}],
    ['site_bug', '切换法典的时候偶尔白屏一下。', 'in_progress', 3 * D, {}, {}],
    ['image_error', '这张图点开原图是 404。', 'verifying', 4 * D, {}, { codex: { id: 'suozhang', title: '所长法典' }, entry: { id: 'demo-404', title: '水手服' } }],
  ];
  return rows.map(([type, description, progressStatus, ago, extra, context]) => {
    const id = uuid();
    const status = STATUS_OF[progressStatus] || 'pending';
    const createdAt = now - ago;
    return { id, status, type, description, progressStatus, createdAt, receivedAt: new Date(createdAt).toISOString(),
      progressStatusUpdatedAt: progressStatus === 'unread' ? 0 : createdAt + H, statusUpdatedAt: createdAt, context, contact: '', ...extra };
  });
}

/* ---- 写入 ---- */

async function main() {
  const reset = process.argv.includes('--reset');
  if (await serverRunning()) fail(`houtai（端口 ${PORT}）还开着；先在预览面板停掉它再跑`);
  if (!existsSync(join(PERSIST, 'd1'))) fail('本地库还没建；先启动一次 houtai（会执行迁移），停掉后再跑');
  const vars = await devVars();
  const tempRoot = join(WORKSPACE, '.tmp', 'wr-temp');
  await mkdir(tempRoot, { recursive: true });
  process.env.TEMP = tempRoot;
  process.env.TMP = tempRoot;
  const configPath = join(tempRoot, 'admin-preview-seed.json');
  // 与 houtai 的 pages dev 参数对应：--d1 COMMUNITY_DB 的本地库 id 就是绑定名；R2 用 --r2 STRINGS_BUCKET=admin-preview-strings 指定的桶名。
  await writeFile(configPath, JSON.stringify({
    name: 'admin-preview-seed', compatibility_date: '2026-07-11', compatibility_flags: ['nodejs_compat'],
    d1_databases: [{ binding: 'COMMUNITY_DB', database_name: 'local-COMMUNITY_DB', database_id: 'COMMUNITY_DB' },
      { binding: 'USER_DB', database_name: 'local-USER_DB', database_id: 'USER_DB' }],
    r2_buckets: [{ binding: 'STRINGS_BUCKET', bucket_name: 'admin-preview-strings' }],
  }, null, 2));
  const { getPlatformProxy } = createRequire(import.meta.url)(await wranglerDir());
  const proxy = await getPlatformProxy({ configPath, remoteBindings: false, persist: { path: PERSIST }, envFiles: [] });
  try {
    const env = { ...proxy.env, ...vars };
    const db = env.COMMUNITY_DB;
    const users = env.USER_DB;
    const existing = await db.prepare('SELECT COUNT(*) AS n FROM submissions').first('n');
    if (existing && !reset) fail(`本地库里已有 ${existing} 篇投稿；要清空重灌就加 --reset`);
    if (reset) {
      await db.batch(['submissions', 'submission_images', 'feedback', 'admin_ops', 'engagement_stats', 'engagement_events', 'engagements', 'birthday_messages']
        .map(table => db.prepare(`DELETE FROM ${table}`)));
      await users.batch(['submission_owners', 'account_deletions', 'account_numbers', 'sessions', 'users']
        .map(table => users.prepare(`DELETE FROM ${table}`)));
      const listed = await env.STRINGS_BUCKET.list({ prefix: 'community/' });
      for (const object of listed.objects) await env.STRINGS_BUCKET.delete(object.key);
    }
    const now = Date.now();

    // 投稿与图片
    const { list, ids } = submissions(now);
    let imageCount = 0;
    for (const item of list) {
      const { imgs, ...fields } = item;
      const images = imagesFor(item, imgs);
      for (const image of images) {
        const [w, h] = [Math.round(image.width / 4), Math.round(image.height / 4)];
        await env.STRINGS_BUCKET.put(image.key, png(w, h, image.hue), { httpMetadata: { contentType: 'image/png' } });
        if (image.origKey) {
          const comment = JSON.stringify({ prompt: item.prompt, uc: item.negative, steps: 28, scale: 5.5, seed: 77211, sampler: 'k_dpmpp_2m' });
          await env.STRINGS_BUCKET.put(image.origKey, png(w, h, image.hue, { Software: 'NovelAI', Source: 'NovelAI Diffusion V4.5', Comment: comment }),
            { httpMetadata: { contentType: 'image/png' } });
        }
        imageCount++;
      }
      const record = { ...fields, updatedAt: fields.publishedAt || fields.hiddenAt || fields.rejectedAt || fields.deletedAt || fields.createdAt,
        images: images.map(({ hue, options, ...image }) => image) };
      await db.batch(importStatements(env, 'community', { id: item.id, status: item.status, revision: 1, record }));
    }

    // 反馈
    const fbs = feedback(now);
    for (const record of fbs) await db.batch(importStatements(env, 'feedback', { id: record.id, status: record.status, revision: 1, record }));

    // 账号：UID 从 10001 起；一个在注销中
    const people = [['qingning@example.com', 10023, 1 * D], ['xiaoyugan@example.com', 10057, 1 * D - 5 * H], ['kiri@example.com', 10061, 20 * H],
      ['leaving@example.com', 10031, 3 * D]];
    const userIds = {};
    for (const [email, uid, ago] of people) {
      const userId = crypto.randomUUID();
      userIds[uid] = userId;
      await users.batch([
        users.prepare('INSERT INTO users (id, email_hash, email_masked, created_at) VALUES (?, ?, ?, ?)')
          .bind(userId, await emailHash(env, email), maskEmail(email), now - ago),
        users.prepare('INSERT INTO account_numbers (uid, user_id, created_at) VALUES (?, ?, ?)').bind(uid, userId, now - ago),
      ]);
    }
    await users.prepare("INSERT INTO account_deletions (user_id, mode) VALUES (?, 'anonymize')").bind(userIds[10031]).run();
    const owners = [[ids.kimono, 10057, 'submit', 5 * H], [ids.knight, 10061, 'admin', 20 * H], [ids.yukata, 10057, 'claim', 18 * H]];
    for (const [submissionId, uid, via, ago] of owners) {
      await users.prepare("INSERT INTO submission_owners (submission_id, user_id, linked_at, via, catalog) VALUES (?, ?, ?, ?, 'production')")
        .bind(submissionId, userIds[uid], now - ago, via).run();
    }

    // 喜欢：总数与近 14 日的增减
    const likeCounts = [[ids.knight, 64], [ids.alley, 51], [ids.library, 38], [ids.yukata, 33], [ids.market, 29], [ids.impasto, 22]];
    for (const [itemId, count] of likeCounts) {
      await db.prepare("INSERT INTO engagement_stats (scope, item_id, kind, like_count, updated_at) VALUES ('community', ?, 'like', ?, ?)")
        .bind(itemId, count, now).run();
    }
    const daily = [3, 5, 2, 8, 6, 4, 9, 7, 5, 11, 6, 8, 12, 9];
    const events = [];
    daily.forEach((count, index) => {
      for (let n = 0; n < count; n++) {
        events.push(db.prepare("INSERT INTO engagement_events (scope, item_id, kind, action, created_at) VALUES ('community', ?, 'like', 'add', ?)")
          .bind(likeCounts[n % likeCounts.length][0], now - (13 - index) * D - n * 60e3));
      }
    });
    await db.batch(events);

    // 生日留言（当年）
    const year = String(wishWindow(now).year);
    const wishes = [['所长生日快乐！谢谢整理了这么多法典。', 'pending', H], ['祝所长新的一岁天天出好图～', 'pending', 2 * H],
      ['生日快乐，顺便问一下 V5 什么时候出新画师', 'held', 5 * H], ['生日快乐！', 'approved', D], ['所长辛苦了，生日快乐', 'approved', D + 2 * H],
      ['加群领资源', 'rejected', 2 * D]];
    for (const [body, status, ago] of wishes) {
      await db.prepare(`INSERT INTO birthday_messages (id, year, body, name, body_key, status, created_at, decided_at, decided_by)
        VALUES (?, ?, ?, '', ?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), year, body, body.replace(/[\s\p{P}]/gu, '').toLowerCase(), status,
        now - ago, status === 'pending' ? null : now - ago + 60e3, status === 'pending' ? null : 'agent').run();
    }

    // 机审「只给建议」、两分钟前的心跳；本期征集话题
    await env.STRINGS_BUCKET.put(MODERATION_SETTINGS_KEY, JSON.stringify({ mode: 'shadow', updatedAt: now - 3 * D, by: 'admin', note: '', revision: crypto.randomUUID() }));
    await env.STRINGS_BUCKET.put(MODERATION_HEARTBEAT_KEY, JSON.stringify({ at: now - 2 * 60e3, runner: 'demo-runner', model: 'demo-model', policy: 'v2', protocol: 2, available: true }));
    await env.STRINGS_BUCKET.put('community/settings/topic.json', JSON.stringify({ title: '雨夜光影', tag: '雨夜光影' }));

    await setStoreMode(env, 'd1');
    await rebuildCommunity({ ...env, STRINGS_PUBLIC_BASE: '/r2' });
    console.log(JSON.stringify({ submissions: list.length, images: imageCount, feedback: fbs.length, accounts: people.length,
      owners: owners.length, wishes: wishes.length, storeMode: 'd1' }));
  } finally {
    await proxy.dispose();
  }
}

await main();
