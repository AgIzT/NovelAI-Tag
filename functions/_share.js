'use strict';

import { createAtlasDataReader } from './_atlas_data.js';
import { readCommunityRecord, findCommunityRecord, toEntry, DEFAULT_COMMUNITY_CATEGORY, PROTECTED_COMMUNITY_MEDIA_URL_PREFIX } from './_lib.js';
import { defaultWorkerCache, safeForActivity } from './_community-hub.js';
import { findProductionEntry } from './_community-preview.js';
import { storeMode } from './_store.js';

const APP_SHELL_PATH = '/index.html';
/* 这条路由返回的是 App 外壳本体：浏览器侧必须每次回源校验（跟静态 / 一致），
   否则发版后有人会拿着旧外壳；边缘留 60 秒只为削抓取器和转发带来的并发峰值。 */
const APP_SHELL_CACHE_CONTROL = 'public, max-age=0, must-revalidate, s-maxage=60';
const SITE_NAME = '法典图鉴';
const SITE_TITLE = '法典图鉴 | NovelAI Tag Atlas';
const SITE_DESCRIPTION = '按图挑选 NovelAI 提示词、画风串与法典条目。';
const INDEXABLE_SHARE_HOSTS = new Set(['novelai.quicktagcloud.com']);
const RELEASE_RE = /^r-[0-9a-f]{20}$/;
const SHARE_BUCKET_HASH = 'sha256-mod';
const SHARE_BUCKET_ID_RE = /^[0-9a-f]{2}$/;
const utf8Encoder = new TextEncoder();

async function shareBucketId(entryId, bucketCount) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8Encoder.encode(String(entryId || ''))));
  return (((digest[0] << 8) | digest[1]) % bucketCount).toString(16).padStart(2, '0');
}

function validBucketMeta(codexShare) {
  const count = codexShare?.buckets;
  return Number.isInteger(count) && count >= 1 && count <= 256
    && codexShare.bucketHash === SHARE_BUCKET_HASH
    && Array.isArray(codexShare.bucketIds);
}

function gradingFlagsMatch(expectedFull, expectedTitleOnly, candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  const full = candidate.shareable === true;
  const titleOnly = candidate.titleOnly === true;
  return full !== titleOnly && full === expectedFull && titleOnly === expectedTitleOnly;
}

function isIndexableShareHost(request) {
  try {
    const url = new URL(request.url);
    return url.protocol === 'https:'
      && url.port === ''
      && INDEXABLE_SHARE_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function shareDataError(message, { transient = false, cause } = {}) {
  const error = new Error(message);
  error.transient = transient;
  if (cause !== undefined) error.cause = cause;
  return error;
}

function isTransientShareDataError(error) {
  return error?.transient === true;
}

function htmlEscape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodePathPart(part) {
  try {
    return { ok: true, value: decodeURIComponent(String(part || '')) };
  } catch {
    return { ok: false, value: '' };
  }
}

function encodePathPart(part) {
  return encodeURIComponent(String(part || ''));
}

function normalizedAliasList(value) {
  // 发布数据来自 R2；损坏的 aliases 字段必须降级为“没有 alias”，不能让一条分享请求 500。
  return Array.isArray(value)
    ? value.map(item => String(item || '').trim()).filter(Boolean)
    : [];
}

function parseSharePath(request) {
  const url = new URL(request.url);
  const rawParts = url.pathname.split('/').filter(Boolean);
  if (rawParts[0] !== 'share') return { ok: false, codexId: '', entryId: '' };
  const pathParts = rawParts.slice(1).filter(Boolean);
  if (pathParts.length > 2) {
    const decoded = pathParts.map(decodePathPart);
    if (decoded.some(part => !part.ok)) return { ok: false, codexId: '', entryId: '' };
    return { ok: true, codexId: decoded[0]?.value || '', entryId: decoded.slice(1).map(part => part.value).join('/') };
  }
  const codex = decodePathPart(pathParts[0] || '');
  const entry = decodePathPart(pathParts[1] || '');
  if (!codex.ok || !entry.ok) return { ok: false, codexId: '', entryId: '' };
  return { ok: true, codexId: codex.value, entryId: entry.value };
}

function originOf(request) {
  return new URL(request.url).origin;
}

function canonicalShareUrl(origin, codexId, entryId = '') {
  const path = entryId
    ? `/share/${encodePathPart(codexId)}/${encodePathPart(entryId)}`
    : `/share/${encodePathPart(codexId)}`;
  return new URL(path, origin).href;
}

function deepLinkUrl(origin, codexId, entryId = '') {
  const url = new URL('/', origin);
  if (codexId) url.searchParams.set('codex', codexId);
  if (entryId) url.searchParams.set('entry', entryId);
  return url.href;
}

function genericCard(origin, targetUrl = '', { transient = false } = {}) {
  return {
    kind: 'generic',
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    image: null,
    canonicalUrl: new URL('/share', origin).href,
    targetUrl: targetUrl || new URL('/', origin).href,
    safe: false,
    transient,
  };
}

async function readAssetJson(context, pathname) {
  const url = new URL(pathname, context.request.url);
  const req = new Request(url.href, { method: 'GET', headers: { accept: 'application/json' } });
  const assets = context.env && context.env.ASSETS;
  let res;
  try {
    res = assets && typeof assets.fetch === 'function'
      ? await assets.fetch(req)
      : await fetch(req);
  } catch (ex) {
    throw shareDataError(`share asset fetch failed: ${pathname}`, { transient: true, cause: ex });
  }
  if (!res || !res.ok) {
    const status = Number(res?.status || 0);
    const transient = status === 408 || status === 425 || status === 429 || status >= 500;
    throw shareDataError(`share asset fetch failed: ${pathname}`, { transient });
  }
  try {
    return await res.json();
  } catch (ex) {
    throw shareDataError(`share asset JSON invalid: ${pathname}`, { transient: true, cause: ex });
  }
}

function normalizedDataPrefix(env) {
  const prefix = String(env?.ATLAS_DATA_PREFIX || 'data').trim().replace(/^\/+|\/+$/g, '');
  return prefix && !prefix.split('/').includes('..') ? prefix : 'data';
}

function publishedDataEnabled(context) {
  if (!context?.env?.ATLAS_DATA_BUCKET) return false;
  const hosts = String(context.env.ATLAS_DATA_HOSTS || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  const hostname = new URL(context.request.url).hostname;
  return hosts.includes('*') || hosts.includes(hostname);
}

async function readR2Json(bucket, key) {
  let object;
  try {
    object = await bucket.get(key);
  } catch (ex) {
    throw shareDataError(`share R2 read failed: ${key}`, { transient: true, cause: ex });
  }
  if (!object) throw shareDataError(`share R2 object missing: ${key}`);
  try {
    return await object.json();
  } catch (ex) {
    throw shareDataError(`share R2 JSON invalid: ${key}: ${ex.message || ex}`, { transient: true, cause: ex });
  }
}

async function loadShareDataset(context) {
  if (publishedDataEnabled(context)) {
    // R2 是正式域/预览绑定的线上唯一副本。绑定已启用后，任何 current 或索引
    // 读取失败都必须交给上层 fail-closed，不能拿旧的静态快照补洞造成版本漂移。
    const prefix = normalizedDataPrefix(context.env);
    const pointerPath = String(context.env.ATLAS_DATA_POINTER || 'current.json');
    if (pointerPath === 'v2/current.json') {
      const reader = createAtlasDataReader(context.env.ATLAS_DATA_BUCKET, prefix);
      const selected = await reader.pointer(pointerPath);
      // The selected release is captured before either file is read. Neither a
      // later pointer change nor a missing shard can select another snapshot.
      await reader.manifest(selected.release);
      const read = async path => {
        try { return await reader.json(selected.release, path); }
        catch (ex) {
          throw shareDataError(`share R2 v2 read failed: ${path}`, { transient: ex?.transient !== false, cause: ex });
        }
      };
      return { index: await read('share-index.json'), read, release: selected.release, source: 'r2-v2' };
    }
    if (pointerPath !== 'current.json') throw new Error('share R2 pointer path is invalid');
    const current = await readR2Json(context.env.ATLAS_DATA_BUCKET, `${prefix}/current.json`);
    const release = String(current?.release || '');
    if (!RELEASE_RE.test(release)) throw new Error('share R2 current pointer is invalid');
    const releasePrefix = `${prefix}/releases/${release}`;
    const read = path => readR2Json(context.env.ATLAS_DATA_BUCKET, `${releasePrefix}/${path}`);
    const index = await read('share-index.json');
    return { index, read, release, source: 'r2' };
  }

  const read = path => readAssetJson(context, `/data/${path}`);
  return {
    index: await read('share-index.json'),
    read,
    release: '',
    source: 'assets',
  };
}

function resolveCodex(index, rawCodexId) {
  if (!rawCodexId || !index || !index.codexes) return null;
  const canonicalId = index.aliases?.[rawCodexId] || rawCodexId;
  const codex = index.codexes[canonicalId];
  if (!codex || codex.id !== canonicalId) return null;
  return { id: canonicalId, codex };
}

function entryCandidates(rawEntryId, rawCodexId, codex) {
  const raw = String(rawEntryId || '');
  const out = [];
  const add = value => {
    const id = String(value || '');
    if (id && !out.includes(id)) out.push(id);
  };
  add(raw);
  const aliases = [rawCodexId, ...normalizedAliasList(codex?.aliases)].filter(Boolean);
  for (const alias of aliases) {
    if (alias === codex?.id) continue;
    // 旧链接方向：alias 前缀曾被写入 URL，但分片使用 canonical 前缀。
    if (raw.startsWith(`${alias}-`) && codex?.id) add(codex.id + raw.slice(alias.length));
  }
  if (codex?.id && raw.startsWith(`${codex.id}-`)) {
    // 反向兼容旧 canonicalizer：它把合并册真实 entry id 错改成了 canonical 前缀。
    // 候选只按明确 aliases 生成，禁止模糊匹配；调用方还会检查命中是否唯一。
    for (const alias of aliases) {
      if (alias === codex.id) continue;
      add(alias + raw.slice(codex.id.length));
    }
  }
  return out;
}

function resolveShareEntry(entries, rawEntryId, rawCodexId, codex) {
  const directId = String(rawEntryId || '');
  const direct = entries?.[directId];
  if (direct && direct.id) return direct;
  const matches = entryCandidates(directId, rawCodexId, codex)
    .slice(1)
    .map(id => entries?.[id])
    .filter(entry => entry && entry.id);
  const unique = [];
  for (const entry of matches) {
    if (!unique.some(item => item.id === entry.id)) unique.push(entry);
  }
  return unique.length === 1 ? unique[0] : null;
}

function safeImage(image) {
  if (!image || !/^https:\/\//i.test(String(image.url || ''))) return null;
  const width = Number(image.width || 0);
  const height = Number(image.height || 0);
  if (!width || !height) return null;
  return {
    url: String(image.url),
    width,
    height,
    alt: String(image.alt || SITE_NAME),
  };
}

async function resolveShareCard(context) {
  const origin = originOf(context.request);
  const path = parseSharePath(context.request);
  if (!path.ok || !path.codexId) return genericCard(origin);
  if (path.codexId === 'community') return resolveCommunityShareCard(context, path);

  let dataset;
  try {
    dataset = await loadShareDataset(context);
  } catch (ex) {
    console.warn(ex);
    // 根索引不可用意味着整套分享数据不可用；即使末端错误是 404 也一律不缓存，
    // 避免修复 release / 部署后仍被 CDN 固化为通用卡。
    return genericCard(
      origin,
      deepLinkUrl(origin, path.codexId, path.entryId),
      { transient: true },
    );
  }
  const index = dataset.index;

  const resolved = resolveCodex(index, path.codexId);
  if (!resolved) return genericCard(origin);
  const { id: codexId, codex } = resolved;
  const targetUrl = deepLinkUrl(origin, codexId, path.entryId || '');

  // 分级：shareable 本出完整卡；titleOnly 本（整本 NSFW）只有词条名，书名/简介/图一律不出。
  if (codex.shareable !== true && codex.titleOnly !== true) return genericCard(origin, targetUrl);

  let codexShare;
  try {
    codexShare = await dataset.read(`share/${encodePathPart(codexId)}.json`);
  } catch (ex) {
    console.warn(ex);
    return genericCard(origin, targetUrl, { transient: isTransientShareDataError(ex) });
  }
  if (!codexShare || codexShare.id !== codexId) return genericCard(origin, targetUrl);
  const indexFull = codex.shareable === true;
  const indexTitleOnly = codex.titleOnly === true;
  const fullShard = codexShare.shareable === true;
  const titleOnlyShard = codexShare.titleOnly === true;
  // 索引与分片属于同一个发布快照，分级标志必须彼此一致；否则宁可不给卡，
  // 不能让一张误标的完整分片绕过 titleOnly 的隐私闸门。
  if (
    indexFull === indexTitleOnly
    || fullShard === titleOnlyShard
    || indexFull !== fullShard
    || indexTitleOnly !== titleOnlyShard
  ) return genericCard(origin, targetUrl);

  if (path.entryId) {
    const aliasOwner = {
      id: codexId,
      aliases: [
        ...normalizedAliasList(codex?.aliases),
        ...normalizedAliasList(codexShare?.aliases),
      ],
    };
    let entries;
    if (codexShare.buckets !== undefined) {
      if (!validBucketMeta(codexShare)) return genericCard(origin, targetUrl);
      const allowedBuckets = new Set(codexShare.bucketIds.filter(id => typeof id === 'string' && SHARE_BUCKET_ID_RE.test(id)));
      const candidates = entryCandidates(path.entryId, path.codexId, aliasOwner);
      const bucketIds = [...new Set(await Promise.all(candidates.map(id => shareBucketId(id, codexShare.buckets))))]
        .filter(id => allowedBuckets.has(id));
      if (!bucketIds.length) return genericCard(origin, targetUrl);
      let loadedBuckets;
      try {
        loadedBuckets = await Promise.all(bucketIds.map(id => dataset.read(`share/${encodePathPart(codexId)}/${id}.json`)));
      } catch (ex) {
        console.warn(ex);
        return genericCard(origin, targetUrl, { transient: isTransientShareDataError(ex) });
      }
      entries = Object.create(null);
      for (let i = 0; i < loadedBuckets.length; i += 1) {
        const bucket = loadedBuckets[i];
        if (!bucket || bucket.id !== codexId || bucket.bucket !== bucketIds[i]
            || !gradingFlagsMatch(fullShard, titleOnlyShard, bucket)
            || !bucket.entries || typeof bucket.entries !== 'object') {
          return genericCard(origin, targetUrl);
        }
        Object.assign(entries, bucket.entries);
      }
    } else {
      entries = codexShare.entries || {};
    }
    const entry = resolveShareEntry(entries, path.entryId, path.codexId, aliasOwner);
    if (!entry || !entry.id) return genericCard(origin, targetUrl);
    const entryTitle = String(entry.title || '').trim();
    const resolvedTargetUrl = deepLinkUrl(origin, codexId, entry.id);
    if (entry.shareable !== true) {
      // 被门控的词条：只借出词条名，不带法典名/分类/提示词/配图。
      if (!entryTitle) return genericCard(origin, targetUrl);
      return {
        kind: 'entry',
        title: `${entryTitle} | ${SITE_NAME}`,
        description: SITE_DESCRIPTION,
        image: null,
        canonicalUrl: canonicalShareUrl(origin, codexId, entry.id),
        targetUrl: resolvedTargetUrl,
        safe: false,
        titleOnly: true,
      };
    }
    if (!fullShard) return genericCard(origin, targetUrl);
    return {
      kind: 'entry',
      title: `${entry.title} · ${codexShare.title} | ${SITE_NAME}`,
      description: entry.description || SITE_DESCRIPTION,
      image: safeImage(entry.image),
      canonicalUrl: canonicalShareUrl(origin, codexId, entry.id),
      targetUrl: resolvedTargetUrl,
      safe: true,
    };
  }

  // 法典级卡片只对 shareable 本开放；titleOnly 本连书名都不出。
  if (!fullShard) return genericCard(origin, targetUrl);
  return {
    kind: 'codex',
    title: `${codexShare.title} | ${SITE_NAME}`,
    description: codexShare.description || SITE_DESCRIPTION,
    image: safeImage(codexShare.cover),
    canonicalUrl: canonicalShareUrl(origin, codexId),
    targetUrl,
    safe: true,
  };
}

/* 共创法典是实时审核数据：不读法典 release 的分享索引，也不缓存已发布状态。
   直接查 approved，确保下架后不再泄露旧标题、说明或图片。 */
async function resolveCommunityShareCard(context, path) {
  const origin = originOf(context.request);
  const requestedImage = Number(new URL(context.request.url).searchParams.get('image'));
  const imageNumber = Number.isFinite(requestedImage) ? Math.max(1, Math.trunc(requestedImage)) : 1;
  let target = new URL(deepLinkUrl(origin, 'community', path.entryId));
  if (path.entryId && imageNumber > 1) target.searchParams.set('image', String(imageNumber));
  const fallback = { ...genericCard(origin, target.href), live: true };
  if (!path.entryId || !context.env?.STRINGS_BUCKET) return fallback;

  let entry;
  try {
    const fromD1 = context.env.COMMUNITY_DB && await storeMode(context.env) === 'd1';
    let record = await readCommunityRecord(context.env, 'approved', path.entryId);
    // 后台合并成套图后被并掉的旧 ID：出套图的卡，链接也指向套图。
    if (!record) {
      const merged = await findCommunityRecord(context.env, path.entryId, ['deleted']);
      const intoId = merged?.record.mergedInto?.id;
      const into = intoId ? await readCommunityRecord(context.env, 'approved', intoId) : null;
      if (into?.merge?.sources?.some(source => source?.id === path.entryId)) {
        record = into;
        target = new URL(deepLinkUrl(origin, 'community', into.id));
      }
    }
    // 读取旧目录、并稿来源期间可能刚完成迁移。D1 已接管时不能发出旧 R2 卡片。
    if (record && !fromD1 && await storeMode(context.env, { fresh: true }) === 'd1') return fallback;
    entry = record ? toEntry(context.env, record) : await findProductionEntry(context.env, path.entryId);
  } catch (error) {
    console.warn('community share read failed', error);
    return fallback;
  }
  if (!entry) return fallback;
  // 投稿标题不保证是匿名编号；门控稿件连标题都不出，避免分享卡绕过主站分级。
  if (!safeForActivity(entry)) return fallback;
  const selectedImage = entry.images[Math.min(imageNumber - 1, Math.max(0, entry.images.length - 1))];
  const file = selectedImage?.file;
  const selectedUrl = file?.startsWith(PROTECTED_COMMUNITY_MEDIA_URL_PREFIX) ? new URL(file, origin).href : file;
  const canonical = new URL(canonicalShareUrl(origin, 'community', entry.id));
  if (imageNumber > 1) canonical.searchParams.set('image', String(imageNumber));
  return {
    kind: 'entry',
    title: `${entry.title || DEFAULT_COMMUNITY_CATEGORY} · 社区绘集 | ${SITE_NAME}`,
    description: entry.comment || SITE_DESCRIPTION,
    image: safeImage(selectedImage && { ...selectedImage, url: selectedUrl, alt: entry.title }),
    canonicalUrl: canonical.href,
    targetUrl: target.href,
    safe: true,
    live: true,
  };
}

/* 卡片 head：注入到 App 外壳的 <head> 最前面，所以 charset 必须排第一（否则被 40 行
   preload 挤出前 1024 字节，中文标题会被猜成别的编码），<base> 必须排在任何相对 URL 之前。
   itemprop/image_src 是给只认老式标记的国内抓取器留的后路，与 og 同源不冲突。 */
function renderMeta(card, { forShell = false } = {}) {
  const image = card.image;
  const type = card.kind === 'entry' ? 'article' : 'website';
  const tags = [['meta', { charset: 'utf-8' }]];
  if (forShell) tags.push(['base', { href: '/' }]);
  else tags.push(['meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }]);
  // 出完整卡的页面就是这条深链的规范地址，允许收录；门控卡（只借词条名）保持不可收录。
  if (!card.safe) tags.push(['meta', { name: 'robots', content: 'noindex, nofollow' }]);
  tags.push(
    ['title', {}, card.title],
    ['link', { rel: 'canonical', href: card.canonicalUrl }],
    ['meta', { name: 'description', content: card.description }],
    ['meta', { property: 'og:site_name', content: SITE_NAME }],
    ['meta', { property: 'og:type', content: type }],
    ['meta', { property: 'og:locale', content: 'zh_CN' }],
    ['meta', { property: 'og:url', content: card.canonicalUrl }],
    ['meta', { property: 'og:title', content: card.title }],
    ['meta', { property: 'og:description', content: card.description }],
    ['meta', { name: 'twitter:card', content: image ? 'summary_large_image' : 'summary' }],
    ['meta', { name: 'twitter:title', content: card.title }],
    ['meta', { name: 'twitter:description', content: card.description }],
  );
  if (image) {
    tags.push(
      ['meta', { property: 'og:image', content: image.url }],
      ['meta', { property: 'og:image:secure_url', content: image.url }],
      ['meta', { property: 'og:image:width', content: image.width }],
      ['meta', { property: 'og:image:height', content: image.height }],
      ['meta', { property: 'og:image:alt', content: image.alt }],
      ['meta', { name: 'twitter:image', content: image.url }],
      ['meta', { name: 'twitter:image:alt', content: image.alt }],
      ['meta', { itemprop: 'image', content: image.url }],
      ['link', { rel: 'image_src', href: image.url }],
    );
  }
  return tags.map(tag => {
    const [name, attrs, text] = tag;
    const attrText = Object.entries(attrs || {})
      .map(([key, value]) => `${key}="${htmlEscape(value)}"`)
      .join(' ');
    if (name === 'title') return `<title>${htmlEscape(text)}</title>`;
    if (name === 'link' || name === 'base') return `<${name} ${attrText}>`;
    return attrText ? `<${name} ${attrText}>` : `<${name}>`;
  }).join('\n');
}

const HEAD_OPEN_RE = /<head\b[^>]*>/i;
const TITLE_RE = /<title\b[^>]*>[\s\S]*?<\/title>/i;
const DESCRIPTION_RE = /<meta\b(?=[^>]*\bname\s*=\s*["']description["'])[^>]*>/i;

async function readAppShell(context) {
  const url = new URL(APP_SHELL_PATH, context.request.url);
  const req = new Request(url.href, { method: 'GET', headers: { accept: 'text/html' } });
  const assets = context.env && context.env.ASSETS;
  let res;
  try {
    res = assets && typeof assets.fetch === 'function' ? await assets.fetch(req) : await fetch(req);
  } catch (ex) {
    throw shareDataError('share app shell fetch failed', { transient: true, cause: ex });
  }
  if (!res || !res.ok) throw shareDataError('share app shell fetch failed', { transient: true });
  const html = await res.text();
  if (!HEAD_OPEN_RE.test(html)) throw shareDataError('share app shell has no <head>', { transient: true });
  return html;
}

/* 把卡片 head 塞进外壳：先摘掉外壳自带的标题与首页简介，
   再整块插到 <head> 之后。真人拿到的是 App 本体，不再有跳转，地址栏就停在这条短链上。 */
function injectCardHead(shell, card) {
  const stripped = shell.replace(TITLE_RE, '').replace(DESCRIPTION_RE, '');
  const open = stripped.match(HEAD_OPEN_RE);
  if (!open) return null;
  const at = stripped.indexOf(open[0]) + open[0].length;
  return `${stripped.slice(0, at)}\n${renderMeta(card, { forShell: true })}${stripped.slice(at)}`;
}

// 外壳取不到时的兜底：静态页 + 手动入口。不做自动跳转——那正是分享卡失效的老毛病。
function renderFallbackHtml(card) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
${renderMeta(card)}
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.6 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#2d2433;background:#f8f3fa}
main{max-width:36rem;padding:24px;text-align:center}
a{color:#7b4cc2}
</style>
</head>
<body>
<main>
<p>法典图鉴暂时没能加载。</p>
<p><a href="${htmlEscape(card.targetUrl)}">点这里继续浏览</a></p>
</main>
</body>
</html>`;
}

function shareEdgeCacheKey(request) {
  try {
    const url = new URL(request.url);
    return `${url.origin}${url.pathname}`;
  } catch {
    return '';
  }
}

export async function renderShareResponse(context) {
  const path = parseSharePath(context.request);
  const canEdgeCache = context.request.method === 'GET' && path.codexId !== 'community';
  const cache = canEdgeCache ? defaultWorkerCache() : null;
  const cacheKey = cache ? shareEdgeCacheKey(context.request) : '';
  if (cache && cacheKey) {
    const hit = await cache.match(cacheKey).catch(() => null);
    if (hit) return hit;
  }

  const card = await resolveShareCard(context);
  let body = null;
  let degraded = false;
  if (context.request.method !== 'HEAD') {
    try {
      body = injectCardHead(await readAppShell(context), card);
    } catch (ex) {
      console.warn(ex);
      body = null;
    }
    if (!body) {
      degraded = true;
      body = renderFallbackHtml(card);
    }
  }
  const uncacheable = context.request.method === 'HEAD' || card.transient || card.live || degraded;
  const headers = {
    'content-type': 'text/html; charset=utf-8',
    // HEAD 不读取外壳，无法判断 GET 是否会走 fallback；一律 no-store，避免它的
    // 缓存元数据反过来污染同 URL 的 GET 响应。
    'cache-control': uncacheable ? 'no-store' : APP_SHELL_CACHE_CONTROL,
  };
  // Pages 的 _headers 不作用于 Function 响应。只有正式域上的完整安全卡允许收录；
  // 预览域、仿冒后缀域和门控/通用卡都必须在响应层显式 noindex（HEAD 也同样生效）。
  if (!card.safe || !isIndexableShareHost(context.request)) {
    headers['x-robots-tag'] = 'noindex, nofollow';
  }
  const response = new Response(body, { status: 200, headers });
  if (cache && cacheKey && !uncacheable) {
    const put = cache.put(cacheKey, response.clone()).catch(() => {});
    if (typeof context.waitUntil === 'function') context.waitUntil(put);
    else await put;
  }
  return response;
}
