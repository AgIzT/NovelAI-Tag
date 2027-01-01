import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { makeAccountEnv } from './account-test-harness.mjs';
import { SqliteD1, readMigrations } from './sqlite-d1-test-harness.mjs';
import { rebuildCommunity } from '../functions/_lib.js';
import { writeNsfwZoneSettings } from '../functions/_community-hub.js';
import { writeModerationSettings, MODERATION_REJECT_REASONS } from '../functions/_community-moderation.js';
import { appealFields } from '../functions/_community-owner.js';
import { linkSubmissions } from '../functions/_account-submissions.js';
import { createSession, emailHash, maskEmail, sessionCookie } from '../functions/_account.js';
import { setStoreMode, writeRecord } from '../functions/_store.js';
import { onRequestGet as community } from '../functions/api/community.js';
import { onRequestPost as submit } from '../functions/api/submit.js';
import * as submitUpload from '../functions/api/submit-upload.js';
import { onRequestPost as owner } from '../functions/api/community-owner.js';
import { onRequestPost as workStats } from '../functions/api/community-work-stats.js';
import * as siteMetrics from '../functions/api/site-metrics.js';
import * as moderation from '../functions/api/admin/community/[[path]].js';
import { applyApprovedEdit } from '../functions/_community-amendment.js';
import * as adminV2 from '../functions/api/admin/v2/[[path]].js';
import * as adminDevice from '../functions/api/admin/device.js';
import * as machineReview from '../functions/api/moderate/community/[[path]].js';
import * as aiRunner from '../functions/api/ai/[[path]].js';
import { onRequestGet as communityZh } from '../functions/api/community-zh.js';
import * as likes from '../functions/api/community-likes/[id].js';
import * as feedback from '../functions/api/feedback.js';
import * as feedbackList from '../functions/api/feedback-public.js';
import * as adminFeedback from '../functions/api/admin/feedback.js';
import * as decideFeedback from '../functions/api/admin/feedback-decide.js';
import * as deleteFeedback from '../functions/api/admin/feedback-delete.js';
import * as accountCode from '../functions/api/account/code.js';
import * as accountLogin from '../functions/api/account/login.js';
import * as accountMe from '../functions/api/account/me.js';
import * as accountProfile from '../functions/api/account/profile.js';
import * as accountAvatar from '../functions/api/account/avatar.js';
import * as accountLogout from '../functions/api/account/logout.js';
import * as accountEmail from '../functions/api/account/email.js';
import * as accountDelete from '../functions/api/account/delete.js';
import * as accountBound from '../functions/api/account/bound-2026.js';
import * as accountSubmissions from '../functions/api/account/submissions.js';
import * as claimSubmissions from '../functions/api/account/submissions/claim.js';
import * as communityAvatar from '../functions/api/community-avatar/[uid].js';
import * as syncPull from '../functions/api/sync/pull.js';
import * as syncPush from '../functions/api/sync/push.js';
import * as snapshots from '../functions/api/sync/snapshots/index.js';
import * as snapshotDay from '../functions/api/sync/snapshots/[day].js';
import { onRequestGet as r2 } from '../functions/r2/[[key]].js';
import { onRequest as share } from '../functions/share/[[path]].js';
import { sourceIndex } from './site-shell.mjs';

const site = fileURLToPath(new URL('../site/', import.meta.url));
const adminToken = 'community-demo';
// 本机审核程序（工具箱/共创机审 的 --local）用这个口令连预览；只在内存演示库里有效。
const moderatorToken = 'community-moderator-local-preview-onlyxxxxx';
const host = '127.0.0.1';
const portArg = process.argv.indexOf('--port');
const port = portArg < 0 ? 8779 : Number(process.argv[portArg + 1]);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('请输入 0 到 65535 的端口');
const siteFonts = process.argv.includes('--site-fonts');
// 默认读原始模块，改完刷新就生效。--dist 按线上写法用合并后的脚本。
const useDist = process.argv.includes('--dist');
const returnsDemo = process.argv.includes('--returns-demo');
const styleDemo = process.argv.includes('--style-demo');
// --nsfw-zone：打开社区绘集的 NSFW 区，并把几篇演示作品和返图标成 NSFW（图仍是常规演示图），用来看分区切换和返图折叠。
const nsfwZone = process.argv.includes('--nsfw-zone');
// --admin：投稿和反馈改存 D1（和正式站一样），挂上新后台 /admin，机审拨到「自动处理」，
// 再种一组机审结果演示稿：自动通过、各类自动退回、转人工、改投 NSFW 区、作者请求复审、已被改判。
const picksDemo = process.argv.includes('--picks-demo');
const feedbackPreview = picksDemo || process.argv.includes('--feedback');
// --merge-demo：另种一位作者的三篇多图投稿（5 + 4 + 3 张，最早那篇没关联账号），图和提示词取自本机的「Enter 法典」，
// 在新后台合成一张 12 张的套图看效果。
const mergeDemo = process.argv.includes('--merge-demo');
const aiDemo = process.argv.includes('--ai-demo');
// --bound-demo：2026 合订本的三种账号（读者、作者、2027 年才注册），登录后看入站展开和账号概览。
const boundDemo = process.argv.includes('--bound-demo');
const adminPreview = styleDemo || aiDemo || feedbackPreview || mergeDemo || process.argv.includes('--admin');
// --human-check：用 Cloudflare 公开的 Turnstile 测试密钥（永远通过）打开登录前的人机验证，需要能连上 Cloudflare。
const humanCheck = process.argv.includes('--human-check')
  ? { ACCOUNT_HUMAN_CHECK: 'true', TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET: '1x0000000000000000000000000000000AA' } : {};
const csp = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'" + (humanCheck.ACCOUNT_HUMAN_CHECK ? ' https://challenges.cloudflare.com' : ''),
  "style-src 'self' 'unsafe-inline'" + (siteFonts ? ' https://fonts.googleapis.com/css2' : ''),
  "font-src 'self' data:" + (siteFonts ? ' https://fonts.gstatic.com/s/' : ''),
  "img-src 'self' data: blob:", "connect-src 'self'", "frame-src " + (humanCheck.ACCOUNT_HUMAN_CHECK ? 'https://challenges.cloudflare.com' : "'none'"),
  "form-action 'self'", "object-src 'none'", "base-uri 'self'",
].join('; ');
const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml',
  '.ico':'image/x-icon', '.woff2':'font/woff2', '.png':'image/png', '.webp':'image/webp', '.jpg':'image/jpeg', '.webmanifest':'application/manifest+json' };
const atlasImageTypes = new Map([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.webp', 'image/webp'],
  ['.gif', 'image/gif'], ['.avif', 'image/avif'],
]);

// 预览只挂载发布数据、缩图和原图三个目录。逻辑路径与真实路径都必须留在挂载点内。
async function atlasFile(root, parts) {
  if (!root || !parts.length || parts.some(part => !part || part.startsWith('.') || /[\\/:\x00-\x1f]/.test(part))) return null;
  const file = await realpath(resolve(root, ...parts)).catch(() => null);
  if (!file || !file.startsWith(root + sep)) return null;
  const physicalParts = file.slice(root.length + 1).split(sep);
  if (physicalParts.some(part => part.startsWith('.')) || extname(file).toLowerCase() !== extname(parts.at(-1)).toLowerCase()) return null;
  const info = await stat(file).catch(() => null);
  return info?.isFile() ? { file, size: info.size } : null;
}

async function localAtlas() {
  if (!process.argv.includes('--atlas')) return null;
  const workspace = resolve(site, '..');
  // 工作树一般只拷了 site/data、没有图片缓存：优先用数据和图片都在的那份，都没有图片时再用只有数据的。
  let dataOnly = null;
  const nested = resolve(workspace, '../../..');
  const roots = [workspace, resolve(workspace, '..', 'NovelAI-Tag')];
  if (nested.endsWith(sep + 'NovelAI-Tag') && workspace.startsWith(resolve(nested, 'output') + sep)) roots.push(nested);
  for (const candidate of new Set(roots)) {
    const root = await realpath(candidate).catch(() => null);
    if (!root) continue;
    const mounts = {};
    for (const [name, dir] of Object.entries({ data:'site/data', images:'site/images', originals:'originals' })) {
      const expected = resolve(root, dir);
      const actual = await realpath(expected).catch(() => null);
      mounts[name] = actual === expected ? actual : null;
    }
    const index = await atlasFile(mounts.data, ['codexes.json']);
    if (!index) continue;
    let catalog;
    try { catalog = JSON.parse(await readFile(index.file, 'utf8')); }
    catch { continue; }
    if (!Array.isArray(catalog) || !catalog.length || catalog.some(book => typeof book?.id !== 'string')) continue;
    const found = { root, ...mounts, catalog: catalog.map(book => {
      // 外部书在本地已留正式回退副本，直接用回退的文件名与资产路径。
      if (!book.dataUrl || book.fallbackDataUrl !== 'data/' + book.id + '.json') return book;
      return { ...book, dataUrl:'', assetBaseUrl:'', assetPathMode:'codex', sourceDataUrl:'',
        fallbackDataUrl:'', version:book.fallbackVersion || book.version };
    }) };
    if (found.images) return found;
    dataOnly ||= found;
  }
  if (dataOnly) return dataOnly;
  console.warn('未发现本地法典书目，使用内置演示书目。');
  return null;
}

const atlas = await localAtlas();

async function atlasResponse(pathname, method) {
  const [, mount, ...encoded] = pathname.split('/');
  if (!['data', 'images', 'originals'].includes(mount)) return null;
  let parts;
  try { parts = encoded.map(decodeURIComponent); } catch { return new Response('missing', { status:404 }); }
  const suffix = extname(parts.at(-1) || '').toLowerCase();
  const type = mount === 'data' ? (suffix === '.json' && 'application/json; charset=utf-8') : atlasImageTypes.get(suffix);
  const found = type && await atlasFile(atlas[mount], parts);
  if (!found) return new Response('missing', { status:404 });
  if (mount === 'data' && parts.length === 1 && parts[0] === 'codexes.json') return Response.json(atlas.catalog);
  if (mount === 'data' && parts.length === 1 && parts[0] === 'media.json') {
    const config = JSON.parse(await readFile(found.file, 'utf8'));
    return Response.json({ ...config, baseUrl:'', localFallback:true });
  }
  const body = method === 'HEAD' ? null : Readable.toWeb(createReadStream(found.file));
  return new Response(body, { headers:{ 'content-type':type, 'content-length':String(found.size) } });
}

const demoArtistBookId = 'artist_nai5_personal';
const demo45 = 'artist_nai45_personal';
const demoRelease = 'r-' + '1'.repeat(20);
async function seedReference() {
  if (!atlas) return { codexId:demoArtistBookId, entryId:demoArtistBookId + '_demo_a' };
  const artistIndex = await atlasFile(atlas.data, ['artist_index.json']);
  if (!artistIndex) return null;
  let index;
  try { index = JSON.parse(await readFile(artistIndex.file, 'utf8')); }
  catch { return null; }
  const version = index?.versions?.n5;
  const entryId = version?.samples?.dairi?.[0];
  if (!entryId || !atlas.catalog.some(book => book.id === version.book)) return null;
  return { codexId:version.book, entryId };
}
const firstReference = await seedReference();

async function seedArtistReturnExamples(env, now) {
  if (!atlas || !atlas.catalog.some(book => book.id === demoArtistBookId)) return [];
  async function catalogData(...parts) {
    const found = await atlasFile(atlas.data, parts);
    if (!found) return null;
    try { return JSON.parse(await readFile(found.file, 'utf8')); }
    catch { console.warn('返图示例无法读取 ' + parts.join('/')); return null; }
  }
  const [book, styles] = await Promise.all([
    catalogData(demoArtistBookId + '.json'), catalogData('artist_styles.json'),
  ]);
  if (!book?.entries?.length) return [];
  const byId = new Map(book.entries.map(entry => [entry.id, entry]));
  const safeArtist = e => e?.path?.[0] === '单画师词典' && e.rating === 'safe' && !e.nsfw;
  const candidates = book.entries.filter(e => safeArtist(e) && byId.has(e.id));
  // 词典每次重排后首页未必还有多图样本。固定保留一组可切换来源和图号的真实例图。
  for (const artist of styles?.artists || []) {
    const group = [artist.e, ...(artist.x || [])].map(s => byId.get(demoArtistBookId + '_' + s)).filter(safeArtist);
    const multi = group.find(row => row.images?.length > 1);
    if (multi && group.length > 1 && !group.includes(candidates[0])) { candidates.splice(1, 0, multi); break; }
  }
  const counts = [1, 3, 6, 2, 0];
  const examples = [];
  const seen = new Set();
  for (const target of candidates) {
    if (examples.length === counts.length) break;
    const suffix = target.id.slice(demoArtistBookId.length + 1);
    const artist = styles?.artists?.find(a => a.e === suffix || a.x?.includes(suffix));
    const ids = artist ? [artist.e, ...(artist.x || [])].map(s => demoArtistBookId + '_' + s) : [target.id];
    if (seen.has(ids[0])) continue;
    seen.add(ids[0]);
    const limit = counts[examples.length];
    const name = target.styleArtistTitle || target.tags?.replace(/^artist:\s*/, '') || target.title;
    const example = { entryId:target.id, name, count:ids.includes(firstReference?.entryId) ? 1 : 0 };
    examples.push(example);
    // 优先取其他来源的画师例图。每张都存为独立演示投稿，让缩略图能打开、也能跳回具体来源。
    const specimens = ids.filter(id => id !== target.id).concat(target.id).map(id => byId.get(id)).filter(safeArtist);
    const used = new Set();
    for (const specimen of specimens) {
      if (example.count >= limit) break;
      const images = specimen.images?.length ? specimen.images : [{ path:specimen.image }];
      for (const [i, image] of images.entries()) {
        if (example.count >= limit) break;
        const path = typeof image === 'string' ? image : image?.path;
        if (!path || (image.label && image.label !== 'safe') || used.has(path)) continue;
        const ext = extname(path).toLowerCase();
        const file = atlasImageTypes.has(ext) && await atlasFile(atlas.images, [specimen.assetCodexId || demoArtistBookId, ...path.split('/')]);
        if (!file) continue;
        used.add(path);
        const seq = examples.length * 100 + example.count + 1;
        const id = 'c0de0001-0000-4000-8000-' + String(seq).padStart(12, '0');
        const key = 'community/img/' + id + '/1' + ext;
        await env.STRINGS_BUCKET.put(key, await readFile(file.file), { httpMetadata:{ contentType:atlasImageTypes.get(ext) } });
        const source = specimen.path[1]?.replace(/[（(]无原图[）)]/g, '') || name;
        // 摆在历史作品里，避免演示返图改变「近期新增」和今日精选。
        const publishedAt = now - 9 * 86400000 - seq * 1000;
        const record = { id, title:source + ' · 例图' + (images.length > 1 ? ' ' + (i + 1) : ''),
          prompt:image.rawTag ?? specimen.tags, negative:image.negative ?? specimen.negative,
          characterPrompts:image.characterPrompts ?? specimen.characterPrompts,
          submitter:'本地演示', comment:'返图布局示例，配图取自 V5 法典「' + source + '」的 ' + name + ' 例图。',
          model:'NAI v5', category:['画风'], rating:'safe', refEntry:{ codexId:demoArtistBookId, entryId:specimen.id },
          createdAt:publishedAt, firstPublishedAt:publishedAt, publishedAt,
          ...(nsfwZone && examples.length === 2 && example.count >= 1 && { nsfw:true, rating:'nsfw' }),
          images:[{ key, width:image.width ?? (i === 0 ? specimen.imageWidth : undefined),
            height:image.height ?? (i === 0 ? specimen.imageHeight : undefined) }],
        };
        await writeRecord(env, 'community', id, null, { status:'approved', record });
        example.count++;
      }
    }
  }
  return examples;
}

const bookMeta = { id:'hub_demo', title:'演示法典', author:'社区绘集', type:'codex', nsfw:false, entryCount:2, imagedCount:1, hasOriginal:true };
const fixedTitles = [
  '星街彗星 · 海天冷光体积光画风串', '高松灯 · 撞色兜帽衫柔和厚涂', '初音未来 · 精致衣料与分层结构串',
  'Velina · 俯视伸展广角构图', '秧秧 · 黑犬汉服国风测试', '罗西 · 灰帽衫兽耳',
];
const classes = ['场景','构图','画风','动作','随手分享','人物'];
const photos = [65, 2, 67, 14, 24, 47].map(i => 'nai5_community_pack_mengshen_' + String(i).padStart(4, '0') + '.jpg');
const routes = new Map([
  ['/api/account/code', accountCode], ['/api/account/login', accountLogin], ['/api/account/me', accountMe],
  ['/api/account/profile', accountProfile], ['/api/account/avatar', accountAvatar],
  ['/api/account/logout', accountLogout], ['/api/account/email', accountEmail], ['/api/account/delete', accountDelete],
  ['/api/account/bound-2026', accountBound],
  ['/api/account/submissions', accountSubmissions], ['/api/account/submissions/claim', claimSubmissions],
  ['/api/sync/pull', syncPull], ['/api/sync/push', syncPush], ['/api/sync/snapshots', snapshots],
  ['/api/feedback', feedback], ['/api/feedback-public',feedbackList], ['/api/admin/feedback', adminFeedback],
  ['/api/admin/feedback-decide',decideFeedback], ['/api/admin/feedback-delete', deleteFeedback],
]);

function fixturePng() {
  const chunk = (name, payload) => {
    const data = Buffer.from(payload);
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length); bytes.write(name,4);
    data.copy(bytes,8); bytes.writeUInt32BE(crc32(bytes.subarray(4,-4)), bytes.length - 4);
    return bytes;
  };
  const width = 160, height = 220, header = Buffer.alloc(13);
  header.writeUInt32BE(width,0); header.writeUInt32BE(height,4); header[8] = 8; header[9] = 2;
  const pixels = Buffer.alloc(height*(1+3*width));
  for (let y=0; y<height; y++) for(let x=0; x<width; x++) {
    const at=y*(1+3*width)+1+3*x; pixels[at]=90+y/3; pixels[at+1]=190-x/2; pixels[at+2]=218;
  }
  const cap = (main, ch) => ({caption:{base_caption:main,char_captions:ch.map(char_caption=>({char_caption}))}});
  const comment = {v4_prompt:cap('artist:dairi, rain, cityscape',['red coat','']), v4_negative_prompt:cap('lowres',['','blur'])};
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('tEXt','Software\0NovelAI'),
    chunk('tEXt','Source\0NovelAI Diffusion V4.5'),chunk('tEXt','Comment\0'+JSON.stringify(comment)),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',[])]);
}
const png = fixturePng();
const env = makeAccountEnv({
  ...humanCheck,
  USER_AVATARS: new MemoryR2(),
  ACCOUNT_MAILER: { async fetch(_url, { body }) {
    console.log('本机演示邮件 · ' + JSON.parse(body).subject);
    return Response.json({ ok: true });
  } },
  STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE:'/r2', ADMIN_TOKEN:adminToken, COMMUNITY_MODERATOR_TOKEN:moderatorToken, COMMUNITY_LIKES_ENABLED:'true',
  COMMUNITY_TRANSLATOR_TOKEN:'community-translator-local-preview-onlyxxxx',
  // --daily-limit：照正式站算每天最多投几篇（账号 8、未登录 2），看第 5 篇提醒和投满提示；要和 --admin 一起用。
  ...(process.argv.includes('--daily-limit') ? {} : { COMMUNITY_SUBMIT_RATE_LIMIT:'off' }),
  RATE_LIMIT_SALT:'fixture-only', ENGAGEMENT_COOKIE_SECRET:'community-preview-only-demo-cookie-secret',
  SITE_METRICS_ENABLED:adminPreview ? 'true' : 'false',
  COMMUNITY_DB:new SqliteD1(await readMigrations(...(adminPreview
    ? ['0001_community_likes.sql','0002_engagement_tombstones.sql','0003_favorites_pickup.sql','0004_submission_guards.sql',
      '0005_site_metrics.sql','0006_birthday_wishes.sql','0007_birthday_messages.sql','0008_community_submit_rate.sql',
      '0009_submissions_feedback.sql','0010_admin_ops.sql','0011_community_merge.sql','0012_community_work_stats.sql',
      '0013_community_public_sync.sql','0014_ai_models.sql','0015_admin_devices.sql','0016_community_zh.sql','0017_zh_gaps.sql','0018_zh_words.sql']
    : ['0001_community_likes.sql','0002_engagement_tombstones.sql','0004_submission_guards.sql']))),
  ASSETS:{fetch: request=>staticResponse(new URL(request.url).pathname)} });
if (adminPreview) {
  await setStoreMode(env, 'd1');
  if (aiDemo) {
    env.LOCAL_AI_DEMO=true;
    await (await import('./ai-demo.mjs')).startAiDemo(env);
  }
  await writeModerationSettings(env.STRINGS_BUCKET, 'enforce', { note:'本机预览' });
}
const localPhotos = await Promise.all(photos.map(async (name, index) => {
  try {
    const location = atlas ? (await atlasFile(atlas.images, ['nai5_community_pack', name]))?.file : resolve(site,'images','nai5_community_pack',name);
    return {bytes:await readFile(location), type:'image/jpeg', ext:'jpg', width:index < 2 ? 733 : 753, height:1100}; }
  catch { return {bytes:png, type:'image/png', ext:'png', width:160, height:220}; }
}));
// 机审结果演示稿：moderation 照机审服务写回的样子（见 functions/api/moderate/community 的 applyModeration），
// 时间从现在往前排，最后一篇在 7 天以前，只在「全部」里出现。
async function seedAiResults(now) {
  const hour = 3600000;
  const MAIN = { model:'gemini-3-flash', channel:'主渠道' };
  const GPT = { model:'gpt-6.2-sol', channel:'备用渠道 2' };
  const demos = [
    { title:'雨夜天台 · 冷色霓虹', status:'approved', ago:1, decision:'approve', reasons:['画面与提示词一致，全年龄'],
      category:['场景'], categoryFrom:'随手分享' },
    { title:'泳池边的午后', status:'rejected', ago:2, decision:'reject', rejectCode:'scale',
      reasons:['泳装裸露面积大，超出常规区尺度'], image:{ outcome:'reject', safety:2 } },
    { title:'海边日落 · 双人', status:'pending', ago:3, decision:'reject', rejectCode:'mismatch',
      reasons:['提示词写两个人，图里只有一个'], image:{ outcome:'reject', consistent:'no' }, appeal:true },
    { title:'换装立绘 · 三视图', status:'pending', ago:4, decision:'hold',
      reasons:['图片签名对不上，可能改过图'], image:{ outcome:'hold', signature:'bad' }, returned:true },
    { title:'废墟骑士 · 断剑', status:'rejected', ago:5, decision:'reject', rejectCode:'mismatch',
      reasons:['提示词写雨夜城市，图里是白天室内', '角色发色和提示词写的银发对不上'], image:{ outcome:'reject', consistent:'no', contradictions:2 } },
    { title:'浴室镜前', status:'pending', ago:6, decision:'hold', zone:true,
      reasons:['判为 NSFW，已改投 NSFW 区，等待重新机审', '浴巾滑落，超出常规区尺度'], image:{ outcome:'reject', safety:2 } },
    { title:'红衣少女 · 构图测试', status:'approved', ago:8, decision:'reject', rejectCode:'mismatch', overturned:true,
      reasons:['提示词里的雨景在图里看不出'], image:{ outcome:'reject', consistent:'partial' } },
    { title:'夜店灯光 · 剪影', status:'approved', ago:20, decision:'approve', nsfw:true, judge:GPT,
      reasons:['NSFW 区稿件，没有重口内容'], image:{ safety:2 } },
    { title:'森林小屋 · 晨雾', status:'hidden', ago:26, decision:'approve', overturned:true, reasons:['画面与提示词一致，全年龄'] },
    { title:'战损机甲', status:'rejected', ago:50, decision:'reject', rejectCode:'gore',
      reasons:['断肢和大量血迹，属于重口'], image:{ outcome:'reject', gore:3 } },
    { title:'古风庭院 · 雪景', status:'rejected', ago:240, decision:'reject', rejectCode:'mismatch',
      reasons:['提示词写春天桃花，图里是雪景'], image:{ outcome:'reject', consistent:'no' } },
  ];
  for (const [i, demo] of demos.entries()) {
    const img = localPhotos[i % localPhotos.length];
    const id = 'c0de0002-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    const key = 'community/img/' + id + '/1.' + img.ext;
    await env.STRINGS_BUCKET.put(key, img.bytes, { httpMetadata:{ contentType:img.type } });
    const checkedAt = now - demo.ago * hour;
    const createdAt = checkedAt - 10 * 60000;
    const moderation = {
      decision:demo.decision, rejectCode:demo.rejectCode || '', reasons:demo.reasons,
      images:[{ index:0, outcome:demo.decision, safety:0, gore:0, consistent:'yes', contradictions:0, judged:12, signature:'ok',
        wdExplicit:0, flags:[], reason:demo.reasons[0], ...(demo.judge || MAIN), ...demo.image }],
      suggestedCategory:demo.category?.[0] || '', model:(demo.judge || MAIN).model, policy:'v6-20261207', digest:'', mode:'enforce', checkedAt,
      ...(demo.decision !== 'hold' && { applied:demo.decision }), ...(demo.categoryFrom && { categoryFrom:demo.categoryFrom }),
    };
    let record = { id, title:demo.title, prompt:'artist:dairi, rain, cityscape', negative:'lowres', category:demo.category || ['随手分享'],
      tags:[], submitter:i % 2 ? '阿青' : '雨点', model:'NAI v4.5', nsfw:Boolean(demo.nsfw || demo.zone), ...(demo.nsfw || demo.zone ? { rating:'nsfw' } : {}),
      createdAt, updatedAt:checkedAt, images:[{ key, width:img.width, height:img.height }], moderation,
      ...(demo.returned && firstReference && { refEntry:firstReference }) };
    if (feedbackPreview && demo.appeal) {
      // 复检与查看原图走管理员资源接口，图片只存在本机内存存储里。
      const protectedKey = 'community/protected-img/' + id + '/1.png';
      const origKey = 'community/protected-img/' + id + '/1.orig.png';
      const bytes = paramsPng([185, 207, 250], { prompt:record.prompt, uc:record.negative, steps:28, scale:6, seed:73 });
      for (const mediaKey of [protectedKey, origKey]) {
        await env.STRINGS_BUCKET.put(mediaKey, bytes, { httpMetadata:{ contentType:'image/png' } });
      }
      record.images = [{ key:protectedKey, origKey, width:120, height:176, model:record.model,
        params:{ source:'NovelAI', via:'stealth', verified:false } }];
    }
    if (demo.decision === 'reject' && demo.status !== 'approved') record.publicReason = MODERATION_REJECT_REASONS[demo.rejectCode];
    if (demo.zone) record.zoneMovedAt = checkedAt;
    if (demo.status === 'approved' || demo.status === 'hidden') Object.assign(record, { reviewedAt:checkedAt, publishedAt:checkedAt, firstPublishedAt:checkedAt });
    // 被你改判的：AI 退回后你通过了，或 AI 通过后你下架了，都在机审后半小时。
    if (demo.overturned) Object.assign(record, demo.status === 'hidden' ? { hiddenAt:checkedAt + 1800000 } : { reviewedAt:checkedAt + 1800000, publishedAt:checkedAt + 1800000 });
    if (demo.appeal) record = { ...record, ...appealFields(record, checkedAt + 3600000) };
    await writeRecord(env, 'community', id, null, { status:demo.status, record });
  }
  console.log('机审结果演示稿 ' + demos.length + ' 篇（机审已拨到「自动处理」）');
}

// 合并为套图演示：同一账号（UID 10088）几分钟内连发的三篇已公开稿，原图带 NovelAI 式参数（CFG、rescale 有一处不同），
// 两位访客的喜欢有一个重叠。在新后台「已公开」里勾这三篇点「合并为套图」。
function paramsPng(rgb, comment) {
  const chunk = (name, payload) => {
    const data = Buffer.from(payload);
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length); bytes.write(name,4);
    data.copy(bytes,8); bytes.writeUInt32BE(crc32(bytes.subarray(4,-4)), bytes.length - 4);
    return bytes;
  };
  const width = 120, height = 176, header = Buffer.alloc(13);
  header.writeUInt32BE(width,0); header.writeUInt32BE(height,4); header[8] = 8; header[9] = 2;
  const pixels = Buffer.alloc(height*(1+3*width));
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const at=y*(1+3*width)+1+3*x; pixels[at]=rgb[0]-y/4; pixels[at+1]=rgb[1]-x/4; pixels[at+2]=rgb[2];
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('tEXt','Software\0NovelAI'),chunk('tEXt','Comment\0'+JSON.stringify(comment)),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',[])]);
}
// --returns-demo 单独使用虚构作品和参数图，保留普通预览与自动回归的默认数据。
const winter = 'snowy town, early evening, glowing windows, pine tree, string lights, warm orange lanterns, ' +
  'a narrow footbridge over a frozen stream, small wooden houses, chimney smoke, ' +
  'a pair of red mittens on a blue bench, fresh footprints, falling snowflakes, ' +
  'distant church bell tower, pink clouds, clear violet sky, watercolor, panoramic view';
const garden = 'morning garden, quiet terrace, glass greenhouse, potted lavender, climbing roses, ' +
  'a watering can beside an old stone path, sunlight through leaves, ' +
  'two sparrows resting on the rim of a fountain, green wooden shutters, ' +
  'wild daisies in tall grass, drifting pollen, long shadows, clear air, soft pencil lines, pastel colors';
const demoParams = prompt => ({ prompt, uc:'lowres', steps:28, scale:6, width:832, height:1216, seed:1001 });
async function seedReturnsDemo(now) {
  const rows = [
    ['温室清晨', '阿青', garden, [150, 223, 182], []],
    ['冬日小镇', '小满', winter, [165, 195, 246], []],
    ['雪后又一晚', '雨点', winter, [212, 172, 233], []],
    ['换上暖色的窗灯', '橘灯', winter.replace('violet sky', 'golden sky'), [255, 196, 150], [1]],
  ];
  const ids = [];
  for (const [i, [title, submitter, prompt, rgb, sources]] of rows.entries()) {
    const id = 'c0de0009-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    const at = now - (rows.length - i) * 1000;
    const key = 'community/img/' + id + '/1.png';
    await env.STRINGS_BUCKET.put(key, paramsPng(rgb, demoParams(prompt)), { httpMetadata:{ contentType:'image/png' } });
    await writeRecord(env, 'community', id, null, { status:'approved', record:{
      id, title, submitter, prompt, negative:'lowres', category:['场景'], tags:['返图演示'], nsfw:false,
      model:'NAI v4.5', createdAt:at, reviewedAt:at, publishedAt:at, firstPublishedAt:at,
      ...(sources.length && { returnSourceIds:sources.map(n => ids[n]), returnUpdatedAt:at }),
      images:[{ key, width:120, height:176 }],
    } });
    ids.push(id);
  }
}

async function seedMergeDemo(now) {
  const userId = 'merge-demo-user';
  const email = 'merge-demo@example.com';
  await env.USER_DB.batch([
    env.USER_DB.prepare('INSERT INTO users (id, email_hash, email_masked, created_at) VALUES (?, ?, ?, ?)')
      .bind(userId, await emailHash(env, email), maskEmail(email), now - 86400000),
    env.USER_DB.prepare('INSERT INTO account_numbers (uid, user_id, created_at) VALUES (?, ?, ?)').bind(10088, userId, now - 86400000),
  ]);
  const prompt = 'artist:wanke, artist:freng, photorealistic, glossy skin, dark background';
  const posts = [
    { title:'自制画风 · 一', images:[[[235,190,200], 7]] },
    { title:'自制画风 · 二', images:[[[200,215,240], 7], [[190,235,210], 7]] },
    { title:'自制画风 · 三', images:[[[240,220,180], 7.5]] },
  ];
  const ids = [];
  for (const [i, post] of posts.entries()) {
    const id = 'c0de0003-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    const createdAt = now - (50 - i * 4) * 60000;
    const images = [];
    for (const [n, [rgb, scale]] of post.images.entries()) {
      const bytes = paramsPng(rgb, { prompt, uc:'lowres, bad hands', steps:28, sampler:'k_euler_ancestral', scale,
        cfg_rescale: scale > 7 ? 0 : 0.3, width:832, height:1216, seed:1000 + i * 10 + n });
      const key = 'community/img/' + id + '/' + (n + 1) + '.png';
      const origKey = 'community/img/' + id + '/' + (n + 1) + '.orig.png';
      await env.STRINGS_BUCKET.put(key, bytes, { httpMetadata:{ contentType:'image/png' } });
      await env.STRINGS_BUCKET.put(origKey, bytes, { httpMetadata:{ contentType:'image/png' } });
      images.push({ key, origKey, width:120, height:176, params:{ source:'NovelAI', via:'text', verified:true } });
    }
    await writeRecord(env, 'community', id, null, { status:'approved', record:{ id, title:post.title, prompt, negative:'lowres, bad hands',
      category:['画风'], tags:i === 1 ? ['自制画风'] : [], comment:i === 1 ? '第二张换了配色。' : '', submitter:'合并演示', model:'NAI v4.5',
      nsfw:false, createdAt, updatedAt:createdAt, reviewedAt:createdAt, publishedAt:createdAt, firstPublishedAt:createdAt, images } });
    ids.push(id);
  }
  await linkSubmissions(env, ids, userId, 'admin');
  const like = env.COMMUNITY_DB.prepare("INSERT INTO engagements (scope, item_id, kind, actor_id, created_at) VALUES ('community', ?, 'like', ?, ?)");
  await env.COMMUNITY_DB.batch([like.bind(ids[0], 'demo-actor-a', now - 40 * 60000), like.bind(ids[0], 'demo-actor-b', now - 39 * 60000),
    like.bind(ids[1], 'demo-actor-b', now - 30 * 60000), like.bind(ids[1], 'demo-actor-c', now - 29 * 60000)]);
  console.log('合并为套图演示稿 3 篇（UID 10088，在「已公开」里）');
}

async function seedMultiImageMergeDemo(now) {
  const book = JSON.parse(await readFile(resolve(site, 'data', 'enter_codex.json'), 'utf8'));
  const byId = new Map(book.entries.map(entry => [entry.id, entry]));
  const userId = 'merge-set-user';
  const email = 'merge@example.com';
  await env.USER_DB.batch([
    env.USER_DB.prepare('INSERT INTO users (id, email_hash, email_masked, created_at) VALUES (?, ?, ?, ?)')
      .bind(userId, await emailHash(env, email), maskEmail(email), now - 20 * 86400000),
    env.USER_DB.prepare('INSERT INTO account_numbers (uid, user_id, created_at) VALUES (?, ?, ?)').bind(10089, userId, now - 20 * 86400000),
    env.USER_DB.prepare('INSERT INTO account_profiles (user_id, display_name, revision) VALUES (?, ?, 1)').bind(userId, '小满'),
  ]);
  const posts = [
    { title:'哥伦比娅 · 月夜', daysAgo:30, linked:false, comment:'同一套画风，五个月夜场景。', tags:['月夜'], images:['0521', '0528', '0530', '0532', '0553'] },
    { title:'哥伦比娅 · 水光', daysAgo:2, linked:true, comment:'水面反光多一些的四张。', tags:['水光'], images:['0554', '0552', '0556', '0550'] },
    { title:'哥伦比娅 · 花海', daysAgo:1, linked:true, comment:'', tags:['花海'], images:['0526', '0549', '0594'] },
  ];
  const ids = [];
  for (const [i, post] of posts.entries()) {
    const id = 'c0de0006-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    const at = now - post.daysAgo * 86400000;
    const images = [];
    for (const [n, number] of post.images.entries()) {
      const entry = byId.get('enter_codex-' + number);
      const key = `community/img/${id}/${n + 1}.jpg`;
      const origKey = `community/img/${id}/${n + 1}.orig.png`;
      await env.STRINGS_BUCKET.put(key, await readFile(resolve(site, 'images', 'enter_codex', entry.image)), { httpMetadata:{ contentType:'image/jpeg' } });
      await env.STRINGS_BUCKET.put(origKey, await readFile(resolve(site, '..', 'originals', 'enter_codex', entry.original)), { httpMetadata:{ contentType:'image/png' } });
      images.push({ key, origKey, width:entry.imageWidth, height:entry.imageHeight, rawTag:entry.tags, negative:entry.negative || '',
        characterPrompts:entry.characterPrompts || [], model:'NAI v5', params:{ source:'NovelAI', via:'text', verified:true } });
    }
    await writeRecord(env, 'community', id, null, { status:'approved', record:{ id, title:post.title, prompt:images[0].rawTag, negative:images[0].negative,
      characterPrompts:images[0].characterPrompts, category:['画风'], tags:post.tags, comment:post.comment, model:'NAI v5', nsfw:false,
      ...(post.linked ? { accountByline:true } : { submitter:'小满' }),
      createdAt:at, updatedAt:at, reviewedAt:at, publishedAt:at, firstPublishedAt:at, images, perImagePrompts:true } });
    ids.push(id);
  }
  await linkSubmissions(env, ids.filter((_, i) => posts[i].linked), userId, 'submit');
  const like = env.COMMUNITY_DB.prepare("INSERT INTO engagements (scope, item_id, kind, actor_id, created_at) VALUES ('community', ?, 'like', ?, ?)");
  await env.COMMUNITY_DB.batch([['a', 0], ['b', 0], ['c', 0], ['b', 1], ['d', 1], ['a', 2], ['e', 2]]
    .map(([actor, i]) => like.bind(ids[i], 'set-actor-' + actor, now - 3600000)));
  console.log('多图稿合并演示 3 篇（UID 10089，作者登录邮箱 merge@example.com，在「已公开」里）');
}

const boundRoles = { reader:'bound-demo-10101', author:'bound-demo-10102', author1:'bound-demo-10104', late:'bound-demo-10103', guest:'' };
async function seedBoundDemo() {
  const accounts = [
    { email:'reader@example.com', uid:10101, name:'晚风', createdAt:Date.UTC(2026, 11, 20, 4), page:1388 },
    { email:'author@example.com', uid:10102, name:'小满', createdAt:Date.UTC(2026, 11, 9, 4), page:612, works:[233, 241, 300, 388, 470, 555, 640] },
    { email:'author1@example.com', uid:10104, name:'听雨', createdAt:Date.UTC(2026, 11, 23, 4), page:1610, works:[412] },
    { email:'late@example.com', uid:10103, name:'新来的', createdAt:Date.UTC(2027, 0, 1, 4) },
  ];
  for (const { email, uid, name, createdAt, page, works = [] } of accounts) {
    const id = 'bound-demo-' + uid;
    await env.USER_DB.batch([
      env.USER_DB.prepare('INSERT INTO users (id, email_hash, email_masked, created_at) VALUES (?, ?, ?, ?)')
        .bind(id, await emailHash(env, email), maskEmail(email), createdAt),
      env.USER_DB.prepare('INSERT INTO account_numbers (uid, user_id, created_at) VALUES (?, ?, ?)').bind(uid, id, createdAt),
      env.USER_DB.prepare('INSERT INTO account_profiles (user_id, display_name, revision) VALUES (?, ?, 1)').bind(id, name),
      ...(page ? [env.USER_DB.prepare('INSERT INTO bound_2026_pages (user_id, page) VALUES (?, ?)').bind(id, page)] : []),
      ...works.map(no => env.USER_DB.prepare('INSERT INTO bound_2026_works (submission_id, no) VALUES (?, ?)').bind('bound-demo-work-' + no, no)),
    ]);
    if (works.length) await linkSubmissions(env, works.map(no => 'bound-demo-work-' + no), id, 'submit');
  }
  console.log('合订本演示账号：' + accounts.map(account => account.email).join('、'));
}
// /demo/bound/<身份>：免验证码换成这个演示账号，清掉「展开过」的记录再进首页，方便反复看入站效果。
async function enterAsBoundDemo(role) {
  const id = boundRoles[role];
  if (id === undefined) return new Response('missing', { status:404 });
  const cookie = id ? sessionCookie(await createSession(env, id)) : sessionCookie('').replace(/Max-Age=\d+/i, 'Max-Age=0');
  const enter = `<!doctype html><meta charset="utf-8"><title>演示</title><script type="module">
    for (const key of ['fadian-bound-2026-shown-2','fadian-account-hint']) localStorage.removeItem(key);
    localStorage.setItem('fadian-onboarding-v1-done','1');
    ${id ? "await (await import('/assets/app/account-client.js')).currentUser();" : ''}
    location.replace('/');
  </script>`;
  return new Response(enter, { headers:{ 'content-type':'text/html; charset=utf-8', 'set-cookie':cookie } });
}

// 挑精选的独立演示。图片只用明确列出的本机常规缩图，缺少图包时仍可看内置样本。
async function seedPicks(now) {
  const book = 'nai5_community_pack';
  const catalog = await readFile(resolve(site, 'data', book + '.json'), 'utf8').catch(() => null);
  if (!catalog) return;
  const entries = new Map(JSON.parse(catalog).entries.filter(e => e.rating === 'safe' && !e.nsfw)
    .map(e => [e.id, e]));
  const examples = [
    ['korean_0003', 'korean_0294'], ['0006'], ['korean_0038'], ['korean_0320'], ['0242', '0243'],
    ['korean_0295'], ['korean_0346'], ['korean_0019'], ['september_2026_0493'], ['korean_0299'],
    ['korean_0244'], ['0157'], ['korean_0332'], ['korean_0293', 'korean_0314'], ['korean_0031'],
    ['0354'], ['korean_0284'], ['september_2026_0443'], ['0368'], ['korean_0011'], ['0141', '0050'],
    ['0235'], ['korean_0023'], ['0181'], ['korean_0504', 'korean_0505'], ['0183'], ['september_2026_0402'],
    ['0191'], ['korean_0008'], ['0044'], ['korean_0010'], ['0228'], ['0188'], ['0071'],
  ];
  const categories = ['画风', '整图分享', '场景氛围', '服装穿搭', '构图动作'];
  const authors = ['清禾', '松子', '一川', '白桃乌龙', '弥生', '雨点', '见月', '木南'];
  const like = env.COMMUNITY_DB.prepare("INSERT INTO engagements (scope, item_id, kind, actor_id, created_at) VALUES ('community', ?, 'like', ?, ?)");
  for (const [i, set] of examples.entries()) {
    const id = 'c0de0007-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    const images = [];
    let title = '';
    for (const suffix of set) {
      const entry = entries.get(book + '_mengshen_' + suffix);
      if (!entry || entry.image !== entry.id + '.jpg') continue;
      const bytes = await readFile(resolve(site, 'images', book, entry.image)).catch(() => null);
      if (!bytes) continue;
      title ||= entry.title;
      const key = 'community/img/' + id + '/' + (images.length + 1) + '.jpg';
      await env.STRINGS_BUCKET.put(key, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
      images.push({ key, width: entry.imageWidth, height: entry.imageHeight, rawTag: entry.tags, model: 'NAI v5' });
    }
    if (!images.length) continue;
    const at = now - (i + 1) * 60000;
    await writeRecord(env, 'community', id, null, { status: 'approved', record: {
      id, title, images, prompt: images[0].rawTag, perImagePrompts: images.length > 1, model: 'NAI v5',
      submitter: authors[i % authors.length], tags: ['本地演示'], category: [categories[i % categories.length]],
      featured: [1, 4, 7, 16, 22].includes(i), nominate: i === 3,
      createdAt: at, publishedAt: at, firstPublishedAt: at, updatedAt: at,
    } });
    const n = (i * 17 + 23) % 47 + 2;
    await env.COMMUNITY_DB.batch(Array.from({ length: n }, (_, j) => like.bind(id, 'picks-actor-' + j, at + j)));
  }
}

// 在演示库里写入各状态样本，不占用投稿或反馈的测试限额。
async function seedFeedback(now) {
  const samples = [
    ['pending', 'unread', 'suggestion', '能不能给收藏夹加一个按最近使用排序的选项？'],
    ['pending', 'unread', 'card_content', '这条提示词的中文注解和例图似乎不一致，想请你核对一下。'],
    ['pending', 'investigating', 'site_bug', '手机上从详情返回列表时，有时会跳回第一张图。', '正在核对返回位置。'],
    ['resolved', 'completed', 'copy_error', '复制多行提示词后，末尾会多一个空行。', '已修复，感谢反馈。'],
    ['ignored', 'declined', 'suggestion', '希望能把网站所有的例图一次打包下载。', '暂时没有批量下载计划。'],
  ];
  for (const [i, [status, progressStatus, type, description, adminReply = '']] of samples.entries()) {
    const id = 'c0de0004-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    const createdAt = now - (i + 1) * 600000;
    const context = i === 1 ? { codex: { id: bookMeta.id, title: bookMeta.title },
      entry: { id: 'hub-demo-artist', title: '雨夜光影 · dairi', path: ['场景'] } } : {};
    const record = { id, status, progressStatus, type, description, adminReply, context,
      createdAt, statusUpdatedAt: createdAt, publicVisible: false, contact: i === 1 ? 'demo@example.test' : '' };
    await writeRecord(env, 'feedback', id, null, { status, record });
  }
}

const now = Date.now();
for (const [i,title] of fixedTitles.entries()) {
  const img = localPhotos[i];
  const id = 'c0de0000-0000-4000-8000-' + String(i+1).padStart(12,'0');
  const key = 'community/img/' + id + '/1.'+img.ext;
  await env.STRINGS_BUCKET.put(key,img.bytes,{httpMetadata:{contentType:img.type}});
  const publishedAt = now - (i < 3 ? i+1 : 30+i*8)*3600000;
  const record = {id,title,prompt:'artist:dairi, rain, cityscape',negative:'lowres',category:[classes[i]],
    tags:i<4?['雨夜光影']:[],submitter:i%2?'阿青':'雨点',featured:i<2,model:i%2?'NAI v4.5':'NAI v5',
    nsfw:false,createdAt:publishedAt,firstPublishedAt:publishedAt,publishedAt,
    refEntry:i===0?firstReference:null,images:[{key,width:img.width,height:img.height}]};
  if (i===5 || (nsfwZone && i===4)) { record.nsfw=true; record.rating='nsfw'; }
  if (feedbackPreview && i < 2) {
    const fields = i === 0 ? { title:'雨夜光影 · 修改标题', tags:['雨夜光影','霓虹'] } : { comment:'补充构图说明' };
    Object.assign(record, applyApprovedEdit(record, fields, { now:now - (i + 1) * 60000 }).record);
  }
  if (feedbackPreview && i === 2) record.nominate = true;
  if (aiDemo && i === 0) {
    record.title='雨夜站台 · 双图';
    record.prompt='night, rain, train station, 1.2::backlighting::, As the last train pulls away, a woman opens a red umbrella. Its reflection ripples in a puddle.';
    record.characterPrompts=[{label:'char1',prompt:'green coat',negative:'hat'}];
    record.perImagePrompts=true;
    const second='community/img/'+id+'/2.'+localPhotos[1].ext;
    await env.STRINGS_BUCKET.put(second,localPhotos[1].bytes,{httpMetadata:{contentType:localPhotos[1].type}});
    record.images.push({key:second,width:localPhotos[1].width,height:localPhotos[1].height,
      rawTag:'night, train interior, She steps into the carriage. The station lights slide past the window.',
      negative:'',characterPrompts:[]});
  }
  await writeRecord(env,'community',id,null,{status:'approved',record});
}
const returnExamples = await seedArtistReturnExamples(env, now);
if (returnsDemo) await seedReturnsDemo(now);
if (nsfwZone) await writeNsfwZoneSettings(env.STRINGS_BUCKET, true);
if (adminPreview) await seedAiResults(now);
if (adminPreview) await seedMergeDemo(now);
if (mergeDemo) await seedMultiImageMergeDemo(now);
if (picksDemo) await seedPicks(now);
if (boundDemo) await seedBoundDemo();
if (feedbackPreview) await seedFeedback(now);
const previewMeta = {id:'hub-demo-artist',title:'雨夜光影 · dairi',tags:'artist:dairi, rain, cityscape',
  negative:'lowres',rating:'safe',path:['场景'],image:'demo.jpg',original:'return.png',imageWidth:600,imageHeight:850};
// 独立预览也提供同一画师的两条例图来源，用真实画师资料布局展示共享返图。
const demoArtistBook = { ...bookMeta, id:demoArtistBookId, title:'V5 画师词典（演示）', imagedCount:2 };
const demoSpecimens = ['a', 'b'].map(source => ({ ...previewMeta, id:demoArtistBookId + '_demo_' + source,
  title:'dairi', tags:'artist:dairi', image:'demo-' + source + '.jpg', path:['单画师词典', '来源 ' + source.toUpperCase()] }));
const fingerprint = createHash('sha256').update(JSON.stringify(demoSpecimens.map(e => [e.id, e.path, e.image, e.rating, e.tags]))).digest('hex');
const data = {
  'codexes.json':[bookMeta,demoArtistBook], 'hub_demo.json':{...bookMeta,entries:[previewMeta,
    {id:'hub-demo-empty',title:'无图词条 · 雾中街景',tags:'fog, street',rating:'safe',path:['场景']}]},
  [demoArtistBookId + '.json']:{...demoArtistBook,entries:demoSpecimens},
  'artist_styles.json':{schema:3,codexId:demoArtistBookId,idPrefix:demoArtistBookId+'_',sourceFingerprint:fingerprint,
    nearRevision:fingerprint.slice(0,16),nearShard:256,parents:[{name:'画风',groups:[0]}],
    groups:[{name:'二次元',parent:0}],artists:[{e:'demo_a',x:['demo_b'],g:0}]},
  'media.json':{imagePrefix:'images',originalPrefix:'originals',localFallback:true},'announcements.json':[],
  'updates.json':[],'about.json':{links:[],tips:[],credits:[]},'artist_index.json':{schema:1,codexModel:{hub_demo:'n5'},
    versions:{n5:{book:'hub_demo',paths:[['场景']],samples:{dairi:['hub-demo-artist','demo.jpg','',0]}}}},
  'tag_zh/core.json':{schema:1,m:{rain:'雨',cityscape:'城市风景',street:'街道',fog:'雾',lowres:'低清'},d:{},a:{},shards:[]},
};
// 同一署名的简单返图、整图创作和待人工稿放在一起，便于核对作者页和展示范围。
const styleExamples = [];
async function styleAuthor(number, name, ids) {
  const user = 'style-demo-' + number;
  const email = user + '@example.com';
  await env.USER_DB.batch([
    env.USER_DB.prepare('INSERT INTO users (id, email_hash, email_masked, created_at) VALUES (?, ?, ?, ?)')
      .bind(user, await emailHash(env, email), maskEmail(email), now - 86400000),
    env.USER_DB.prepare('INSERT INTO account_numbers (uid, user_id, created_at) VALUES (?, ?, ?)').bind(number, user, now - 86400000),
    env.USER_DB.prepare('INSERT INTO account_profiles (user_id, display_name, revision) VALUES (?, ?, 1)').bind(user, name),
  ]);
  await linkSubmissions(env, ids, user, 'submit');
}

// 可选的本地常规区对照样本，只接受内嵌的展示图和示例字段。另建演示署名、ID 与媒体键。
async function seedStylePair(file) {
  const pair = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(pair) || pair.length !== 2) throw Error('多画风提醒需要两篇本地样本');
  pair.sort((a,b) => a.createdAt - b.createdAt);
  const ids = [];
  for (const [i, sample] of pair.entries()) {
    const id = 'c0de0018-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    const { source, series } = sample;
    if (sample.nsfw || !Array.isArray(sample.images) || !sample.images.length || sample.images.length > 25
      || !/^[0-9a-f]{32}$/.test(series) || ![demoArtistBookId, demo45].includes(source.codexId)) throw Error('多画风样本无效');
    const images = [];
    for (const [index, pic] of sample.images.entries()) {
      const bytes = Buffer.from(pic.data, 'base64');
      if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') throw Error('演示图需为 WebP');
      const key = 'community/img/' + id + '/' + (index + 1) + '.webp';
      await env.STRINGS_BUCKET.put(key, bytes, { httpMetadata: { contentType: 'image/webp' } });
      images.push({ key, width: pic.width, height: pic.height });
    }
    const at = now - 3600000 + sample.createdAt - pair.at(-1).createdAt;
    const moderation = { decision: 'approve', applied: 'approve', mode: 'enforce', checkedAt: at,
      styleReview: { refEntry: source, series, matched: true }, reasons: [],
      images: images.map((_, index) => ({index, outcome:'approve'})) };
    const record = { id, title: sample.title, accountByline: true, prompt: sample.prompt, characterPrompts: sample.characterPrompts,
      images, category: ['画风'], createdAt: at, updatedAt: at, reviewedAt: at, firstPublishedAt: at, publishedAt: at,
      moderation, comment: '本机复核样本，使用演示账号。' };
    await writeRecord(env, 'community', id, null, { status: 'approved', record });
    ids.push(id);
  }
  await styleAuthor(10086, '对照演示', ids);
}
if (styleDemo) {
  const pairArg = process.argv.indexOf('--style-pair');
  if (pairArg >= 0) await seedStylePair(process.argv[pairArg + 1]);
  const linked = [];
  env.ATLAS_DATA_BUCKET = new MemoryR2();
  await env.ATLAS_DATA_BUCKET.put('data/current.json', JSON.stringify({ release: demoRelease }));
  // 可选的本地发布索引只装入内存，试投和直接批准也能走真实的原配方核对。目录不作静态挂载。
  const indexArg = process.argv.indexOf('--style-index');
  if (indexArg >= 0) {
    const root = await realpath(process.argv[indexArg + 1]);
    for (const key of '0123456789abcdef') {
      const file = await atlasFile(root, [key + '.json']);
      if (!file) throw Error('本机画风索引缺少 ' + key + '.json');
      await env.ATLAS_DATA_BUCKET.put('data/releases/' + demoRelease + '/style_returns/' + key + '.json', await readFile(file.file));
    }
    console.log('已载入本机画风索引，可以试投原配方。');
  }
  if (!atlas) {
    const meta = { ...demoArtistBook, id: demo45, title: 'V4.5 画师词典（演示）' };
    data['codexes.json'].push(meta);
    data[demo45 + '.json'] = { ...meta, entries: [{ ...demoSpecimens[0], id: 'demo45_sample', tags: 'artist:spring', title: 'spring' }] };
    for (const id of [demoArtistBookId, demo45]) {
      data[id + '.json'].entries.push({ ...demoSpecimens[1], id: id + '_group', path: ['画风组词典'], title: '雨夜画风',
        tags: '1.2::artist:dairi::, 0.7::artist:spring::' });
    }
  }
  for (const book of [demoArtistBookId, demo45]) {
    const raw = await (await staticResponse('/data/' + book + '.json')).json();
    const rows = raw.entries || [];
    for (const kind of ['单画师词典', '画风组词典']) {
      const entry = rows.find(row => row.path?.[0] === kind && row.tags && row.image &&
        (!row.rating || row.rating === 'safe') && !row.nsfw && !row.level && !row.path.some(p => /nsfw|r18|重口/i.test(p)));
      if (!entry) continue;
      const refEntry = { codexId: book, entryId: entry.id, title: entry.title };
      const name = (book === demo45 ? 'V4.5 ' : 'V5 ') + (kind === '单画师词典' ? '单画师' : '画风串');
      styleExamples.push({ name, refEntry });
      const image = await staticResponse('/images/' + (entry.assetCodexId || book) + '/' + entry.image);
      const bytes = image.ok ? new Uint8Array(await image.arrayBuffer()) : png;
      const i = styleExamples.length;
      const original = i === 1 || i === 4;
      const held = i === 4;
      const source = i !== 2;
      const status = held ? 'pending' : 'approved';
      const id = 'c0de0008-0000-4000-8000-' + String(i).padStart(12, '0');
      const key = 'community/img/' + id + '/1' + extname(entry.image);
      await env.STRINGS_BUCKET.put(key, bytes, { httpMetadata: { contentType: image.headers.get('content-type') || 'image/png' } });
      const at = now - i * 60000;
      const level = ['沿用原串', '简单动作', '场景创作', '待人工确认'][i - 1];
      const moderation = { decision: held ? 'hold' : 'approve', mode: 'enforce', checkedAt: at,
        ...(!original && {styleReview: { refEntry, matched: !source, series: String(i).repeat(32) }}),
        reasons: [held ? '没有可核验的参数' : '本机演示'],
        images: [{ index: 0, outcome: i === 4 ? 'hold' : 'approve', flags: i === 4 ? ['artist_only'] : [] }],
        ...(held ? {} : { applied: 'approve' }) };
      const record = { id, title: name + ' · ' + level, accountByline: true, model: book === demo45 ? 'NAI v4.5' : 'NAI v5',
        prompt: entry.tags + ['', ', smiling', ', night, rain, neon lights, cityscape, reflection in a puddle', ''][i - 1],
        comment: '本机模拟展示范围，配图取自法典。', category: ['画风'], ...(source && {refEntry}), moderation, createdAt: at, updatedAt: at,
        images: [{ key, width: entry.imageWidth, height: entry.imageHeight }],
        ...(original && { styleOriginal: refEntry }), ...(!held && { firstPublishedAt: at, publishedAt: at, returnOnly: original }) };
      await writeRecord(env, 'community', id, null, { status, record });
      linked.push(id);
    }
  }
  await styleAuthor(10085, '返图演示', linked);
}
await rebuildCommunity(env);
async function staticResponse(path, method = 'GET') {
  if (styleDemo && path.startsWith('/data/releases/' + demoRelease + '/')) {
    const res = await staticResponse('/data/' + path.split('/').at(-1), method);
    res.headers.set('x-atlas-data-release', demoRelease);
    return res;
  }
  if (atlas) {
    const local = await atlasResponse(path, method);
    if (local) return local;
  }
  if (returnsDemo && path === '/demo/garden.png') return new Response(paramsPng([140, 206, 187], demoParams(garden)), {headers:{'content-type':'image/png'}});
  if (path === '/demo/return.png' || path === '/originals/hub_demo/return.png' || path === '/originals/'+demoArtistBookId+'/return.png') return new Response(png,{headers:{'content-type':'image/png'}});
  if (path === '/images/hub_demo/demo.jpg' || path === '/images/'+demoArtistBookId+'/demo-a.jpg') return new Response(localPhotos[0].bytes,{headers:{'content-type':localPhotos[0].type}});
  if (path === '/images/'+demoArtistBookId+'/demo-b.jpg') return new Response(localPhotos[1].bytes,{headers:{'content-type':localPhotos[1].type}});
  if (styleDemo && path.startsWith('/images/' + demo45 + '/')) return new Response(png, { headers:{'content-type':'image/png'} });
  if (path.startsWith('/data/')) return Response.json(data[path.slice(6)] ?? {});
  if (path === '/') path='/index.html';
  if (path === '/strings') path='/strings.html';
  if (path === '/admin') path='/admin.html';
  if (!['/index.html','/review.html','/admin.html','/strings.html','/manifest.webmanifest','/favicon.ico'].includes(path)
      && !(path.startsWith('/assets/') && types[extname(path)])) return new Response('missing',{status:404});
  const local = await realpath(resolve(site,'.'+path)).catch(()=>null);
  if (!local || !local.startsWith(resolve(site)+sep)) return new Response('missing',{status:404});
  let body = await readFile(local);
  if (path.endsWith('.html')) body = body.toString('utf8').replace(/<link\b[^>]+(?:preconnect|dns-prefetch)[^>]*>/gi,'');
  if (path === '/index.html' && !useDist) body = sourceIndex(body);
  if (path === '/admin.html' && !siteFonts) body = body.replace(/<link\b[^>]+fonts\.googleapis\.com[^>]*>/gi, '');
  return new Response(body,{headers:{'content-type':types[extname(path)]}});
}

async function dispatch(context) {
  const {request} = context, {pathname} = new URL(request.url);
  const method = request.method;
  if (boundDemo && method === 'GET' && pathname.startsWith('/demo/bound/')) return enterAsBoundDemo(pathname.slice(12));
  if (adminPreview && pathname==='/api/admin/device' && method==='POST') return adminDevice.onRequestPost(context);
  if (adminPreview && pathname==='/api/admin/device' && method==='GET') return adminDevice.onRequestGet(context);
  if (adminPreview && pathname.startsWith('/api/ai/') && method==='POST') {
    context.params.path=pathname.split('/').slice(3);
    return aiRunner.onRequestPost(context);
  }
  if (pathname === '/api/community' && method==='GET') return community(context);
  if (pathname === '/api/community-zh' && method==='GET') return communityZh(context);
  if (pathname === '/api/submit' && method==='POST') return submit(context);
  if (pathname === '/api/submit-upload' && method==='POST') return submitUpload.onRequestPost(context);
  if (pathname === '/api/submit-upload' && method==='PUT') return submitUpload.onRequestPut(context);
  if (pathname === '/api/community-owner' && method==='POST') return owner(context);
  if (pathname === '/api/community-work-stats' && method==='POST') return workStats(context);
  if (adminPreview && pathname === '/api/site-metrics' && method==='GET') return siteMetrics.onRequestGet(context);
  if (adminPreview && pathname === '/api/site-metrics' && method==='POST') return siteMetrics.onRequestPost(context);
  if (/^\/api\/sync\/snapshots\/[^/]+$/.test(pathname) && method === 'GET') {
    context.params.day = pathname.split('/').at(-1);
    return snapshotDay.onRequestGet(context);
  }
  if (/^\/api\/admin\/community(?:\/|$)/.test(pathname)) {
    context.params.path = pathname.split('/').slice(4);
    if (method==='GET') return moderation.onRequestGet(context);
    if (method==='POST') return moderation.onRequestPost(context);
  }
  if (adminPreview && /^\/api\/admin\/v2(?:\/|$)/.test(pathname)) {
    context.params.path = pathname.split('/').slice(4);
    if (method==='GET') return adminV2.onRequestGet(context);
    if (method==='POST') return adminV2.onRequestPost(context);
  }
  if (/^\/api\/moderate\/community(?:\/|$)/.test(pathname)) {
    context.params.path = pathname.split('/').slice(4);
    if (method==='GET') return machineReview.onRequestGet(context);
    if (method==='POST') return machineReview.onRequestPost(context);
  }
  if (pathname.startsWith('/api/community-likes/')) {
    context.params.id=pathname.split('/').at(-1);
    if (method==='PUT') return likes.onRequestPut(context);
    if (method==='DELETE') return likes.onRequestDelete(context);
  }
  if (/^\/api\/community-avatar\/[^/]+$/.test(pathname) && (method==='GET' || method==='HEAD')) {
    context.params.uid = pathname.split('/').at(-1);
    return communityAvatar.onRequestGet(context);
  }
  if (pathname.startsWith('/r2/') && ['HEAD','GET'].includes(method)) {
    context.params.key=pathname.slice(4).split('/');
    return r2(context);
  }
  if (/^\/share(?:\/|$)/.test(pathname) && ['HEAD','GET'].includes(method)) return share(context);
  const handler = routes.get(pathname)?.['onRequest'+method[0]+method.slice(1).toLowerCase()];
  if(handler) return handler(context);
  if (method==='GET' || method==='HEAD') return staticResponse(pathname, method);
  return new Response('missing',{status:404});
}
const server=createServer(async (req,res)=>{
  try {
    const authority = host + ':' + server.address().port;
    if (req.headers.host !== authority || (req.headers.origin && req.headers.origin !== 'http://'+authority)) {
      res.writeHead(403).end(); return;
    }
    const url = new URL(req.url,'http://'+authority);
    if(url.host!==authority) {res.writeHead(403).end();return;}
    const parts=[]; let size=0;
    for await(const bytes of req) {
      size+=bytes.length;
      if(size>68*1024*1024) {res.writeHead(413).end();return;}
      parts.push(bytes);
    }
    const request=new Request(url,{method:req.method,headers:req.headers,body:parts.length?Buffer.concat(parts):undefined});
    const response=await dispatch({env,request,params:{},waitUntil:promise=>promise.catch(()=>console.warn('本地异步操作未完成'))});
    const headers=Object.fromEntries(response.headers);
    Object.assign(headers,{'cache-control':'no-store','content-security-policy':csp,'x-dns-prefetch-control':'off'});
    res.writeHead(response.status,headers);
    if (req.method === 'HEAD' || !response.body) res.end();
    else await pipeline(Readable.fromWeb(response.body), res);
  } catch(error) {
    console.error(error.message); if(!res.headersSent) res.writeHead(500);res.end('local preview error');
  }
});
server.on('error',error=>{console.error('本地预览启动失败：'+error.message);process.exitCode=1;});
server.listen(port,host,()=>{
  const base='http://'+host+':'+server.address().port;
  console.log(atlas ? '静态法典只读目录 ' + atlas.root : '演示书目：普通词条与 V5 单画师返图');
  for (const example of returnExamples) {
    const route = new URLSearchParams({c:demoArtistBookId, entry:example.entryId});
    console.log('返图示例 · ' + example.name + '（' + example.count + ' 组） ' + base + '/?' + route);
  }
  if (adminPreview && !feedbackPreview) console.log('新后台 '+base+'/admin#ai    演示口令 '+adminToken);
  console.log('主站 '+base+'/    共创 '+base+'/?c=community\n审核 '+base+'/review.html    演示口令 '+adminToken+'\n两角色测试原图 '+base+'/demo/return.png\n登录可用 demo@example.com，验证码显示在本窗口。关闭窗口即清空本次账号、收藏与试投数据。');
  if (boundDemo) console.log('合订本入站效果 '+Object.keys(boundRoles).map(role => base+'/demo/bound/'+role).join('  '));
  for (const { name, refEntry } of styleExamples) console.log(name, base + '/?' + new URLSearchParams({ c:refEntry.codexId, entry: refEntry.entryId }));
  const startUrl = base + (styleDemo ? '/admin#review' : aiDemo ? '/admin#models' : picksDemo ? '/admin#plaza' : feedbackPreview ? '/admin#feedback' : '/?c=community');
  if (styleDemo) console.log('多画风提醒演示 ' + startUrl + '  口令 ' + adminToken + '。打开「投稿审核 → 多画风」。');
  if (returnsDemo) console.log('\n返图演示 · 拖入测试图触发询问 → ' + base + '/demo/garden.png\n点开《冬日小镇》可看返图，详情底部还有使用相同提示词的作品。');
  if (feedbackPreview || aiDemo) console.log('\n管理后台（仅本机演示，关闭窗口即清空） ' + startUrl + '\n演示口令：' + adminToken);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    const browser = spawn('explorer.exe', [startUrl], { detached: true, windowsHide: true, stdio: 'ignore' });
    browser.on('error', () => console.warn('请在浏览器打开上方共创地址。'));
    browser.unref();
  }
});
