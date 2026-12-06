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
import { writeCanonical } from '../functions/_record-store.js';
import { onRequestGet as community } from '../functions/api/community.js';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestPost as owner } from '../functions/api/community-owner.js';
import * as moderation from '../functions/api/admin/community/[[path]].js';
import * as machineReview from '../functions/api/moderate/community/[[path]].js';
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
import * as accountSubmissions from '../functions/api/account/submissions.js';
import * as claimSubmissions from '../functions/api/account/submissions/claim.js';
import * as communityAvatar from '../functions/api/community-avatar/[uid].js';
import * as syncPull from '../functions/api/sync/pull.js';
import * as syncPush from '../functions/api/sync/push.js';
import * as snapshots from '../functions/api/sync/snapshots/index.js';
import * as snapshotDay from '../functions/api/sync/snapshots/[day].js';
import { onRequestGet as r2 } from '../functions/r2/[[key]].js';
import { onRequest as share } from '../functions/share/[[path]].js';

const site = fileURLToPath(new URL('../site/', import.meta.url));
const adminToken = 'community-demo';
// 本机审核程序（工具箱/共创机审 的 --local）用这个口令连预览；只在内存演示库里有效。
const moderatorToken = 'community-moderator-local-preview-onlyxxxxx';
const host = '127.0.0.1';
const portArg = process.argv.indexOf('--port');
const port = portArg < 0 ? 8779 : Number(process.argv[portArg + 1]);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('请输入 0 到 65535 的端口');
const siteFonts = process.argv.includes('--site-fonts');
// --nsfw-zone：打开社区绘集的 NSFW 区，并把几篇演示作品和返图标成 NSFW（图仍是常规演示图），用来看分区切换和返图折叠。
const nsfwZone = process.argv.includes('--nsfw-zone');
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
const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml',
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
  for (const candidate of new Set([workspace, resolve(workspace, '..', 'NovelAI-Tag')])) {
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
        await writeCanonical(env.STRINGS_BUCKET, 'community', id, null, { status:'approved', record });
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
  COMMUNITY_SUBMIT_RATE_LIMIT:'off',
  RATE_LIMIT_SALT:'fixture-only', ENGAGEMENT_COOKIE_SECRET:'community-preview-only-demo-cookie-secret',
  COMMUNITY_DB:new SqliteD1(await readMigrations('0001_community_likes.sql','0002_engagement_tombstones.sql','0004_submission_guards.sql')),
  ASSETS:{fetch: request=>staticResponse(new URL(request.url).pathname)} });
const localPhotos = await Promise.all(photos.map(async (name, index) => {
  try {
    const location = atlas ? (await atlasFile(atlas.images, ['nai5_community_pack', name]))?.file : resolve(site,'images','nai5_community_pack',name);
    return {bytes:await readFile(location), type:'image/jpeg', ext:'jpg', width:index < 2 ? 733 : 753, height:1100}; }
  catch { return {bytes:png, type:'image/png', ext:'png', width:160, height:220}; }
}));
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
  await writeCanonical(env.STRINGS_BUCKET,'community',id,null,{status:'approved',record});
}
const returnExamples = await seedArtistReturnExamples(env, now);
if (nsfwZone) await writeNsfwZoneSettings(env.STRINGS_BUCKET, true);
await rebuildCommunity(env);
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
async function staticResponse(path, method = 'GET') {
  if (atlas) {
    const local = await atlasResponse(path, method);
    if (local) return local;
  }
  if (path === '/demo/return.png' || path === '/originals/hub_demo/return.png' || path === '/originals/'+demoArtistBookId+'/return.png') return new Response(png,{headers:{'content-type':'image/png'}});
  if (path === '/images/hub_demo/demo.jpg' || path === '/images/'+demoArtistBookId+'/demo-a.jpg') return new Response(localPhotos[0].bytes,{headers:{'content-type':localPhotos[0].type}});
  if (path === '/images/'+demoArtistBookId+'/demo-b.jpg') return new Response(localPhotos[1].bytes,{headers:{'content-type':localPhotos[1].type}});
  if (path.startsWith('/data/')) return Response.json(data[path.slice(6)] ?? {});
  if (path === '/') path='/index.html';
  if (path === '/strings') path='/strings.html';
  if (!['/index.html','/review.html','/strings.html','/manifest.webmanifest','/favicon.ico'].includes(path)
      && !(path.startsWith('/assets/') && types[extname(path)])) return new Response('missing',{status:404});
  const local = await realpath(resolve(site,'.'+path)).catch(()=>null);
  if (!local || !local.startsWith(resolve(site)+sep)) return new Response('missing',{status:404});
  let body = await readFile(local);
  if (path.endsWith('.html')) body = body.toString('utf8').replace(/<link\b[^>]+(?:preconnect|dns-prefetch)[^>]*>/gi,'');
  return new Response(body,{headers:{'content-type':types[extname(path)]}});
}

async function dispatch(context) {
  const {request} = context, {pathname} = new URL(request.url);
  const method = request.method;
  if (pathname === '/api/community' && method==='GET') return community(context);
  if (pathname === '/api/submit' && method==='POST') return submit(context);
  if (pathname === '/api/community-owner' && method==='POST') return owner(context);
  if (/^\/api\/sync\/snapshots\/[^/]+$/.test(pathname) && method === 'GET') {
    context.params.day = pathname.split('/').at(-1);
    return snapshotDay.onRequestGet(context);
  }
  if (/^\/api\/admin\/community(?:\/|$)/.test(pathname)) {
    context.params.path = pathname.split('/').slice(4);
    if (method==='GET') return moderation.onRequestGet(context);
    if (method==='POST') return moderation.onRequestPost(context);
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
  console.log('主站 '+base+'/    共创 '+base+'/?c=community\n审核 '+base+'/review.html    演示口令 '+adminToken+'\n两角色测试原图 '+base+'/demo/return.png\n登录可用 demo@example.com，验证码显示在本窗口。关闭窗口即清空本次账号、收藏与试投数据。');
  if (process.argv.includes('--open') && process.platform === 'win32') {
    const browser = spawn('explorer.exe', [base + '/?c=community'], { detached: true, windowsHide: true, stdio: 'ignore' });
    browser.on('error', () => console.warn('请在浏览器打开上方共创地址。'));
    browser.unref();
  }
});
