import { t as uiText, uiMsg } from './ui-language.js';
/* 账号资料（自定义头像与名称）的纯逻辑、本机隔离存储与客户端 Canvas 裁剪导出。
   - 纯校验与合并函数不碰 DOM，测试见 tools/test_account_ui_state.mjs。
   - 客户端裁剪重绘到 256×256 离屏 Canvas，天然剥离 EXIF 与 NovelAI 生成元数据。 */

export const ACCOUNT_PROFILE_KEY = 'fadian-account-profile-v1';

export const PROFILE_LIMITS = Object.freeze({
  // 名称与社区绘集署名长度上限保持一致（测试有防漂移断言）。
  maxNameLength: 20,
  maxAuthorUrlLength: 512,
  maxAvatarSourceBytes: 5 * 1024 * 1024,
  avatarOutputSize: 256,
  maxAvatarDataUrlBytes: 96 * 1024,
  minZoom: 1,
  maxZoom: 3,
});

// 6 套预设色卡头像：主题强调色 + 枢纽精选色卡（#159 极光 / #154 鼠尾草 / #150 苏打 / #149 夜紫粉）+ 素墨灰阶
export const AVATAR_PRESETS = Object.freeze([
  Object.freeze({
    id: 'accent',
    get label() { return uiText('主题色'); },
    bg: 'var(--accent)',
    fg: 'var(--on-accent)',
  }),
  Object.freeze({
    id: 'aurora',
    get label() { return uiText('极光'); },
    bg: 'linear-gradient(135deg,#8eb7ff 0%,#c6cfff 42%,#e7d6ff 72%,#ffe3e8 100%)',
    fg: '#1e253c',
  }),
  Object.freeze({
    id: 'sage',
    get label() { return uiText('鼠尾草'); },
    bg: 'linear-gradient(135deg,#d6e8d2 0%,#a8cba0 52%,#6f9e68 100%)',
    fg: '#162915',
  }),
  Object.freeze({
    id: 'soda',
    get label() { return uiText('苏打雾'); },
    bg: 'linear-gradient(135deg,#dfd3ff 0%,#bce3ff 48%,#c4f0ec 76%,#ffe0d2 100%)',
    fg: '#1d2738',
  }),
  Object.freeze({
    id: 'midnight',
    get label() { return uiText('夜紫粉'); },
    bg: 'linear-gradient(155deg,#15182e 0%,#45297a 46%,#9f42b8 78%,#ef7bb8 100%)',
    fg: '#ffffff',
  }),
  Object.freeze({
    id: 'ink',
    get label() { return uiText('素墨'); },
    bg: 'linear-gradient(135deg,#2a2b33 0%,#4a4c58 100%)',
    fg: '#f3f3f7',
  }),
]);

const PRESET_MAP = new Map(AVATAR_PRESETS.map(item => [item.id, item]));
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const RESERVED_DEFAULT_NAME_RE = /^用户\s*#\s*\d+$/;
const DEFAULT_IGNORABLE_RE = /\p{Default_Ignorable_Code_Point}/gu;
const DATA_IMAGE_RE = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;
const SAFE_HTTP_AVATAR_RE = /^https:\/\/[^\s"'<>]+$/;
const SAFE_REL_AVATAR_RE = /^\/(?:r2|api)\/[^\s"'<>]+$/;
const PUBLIC_AVATAR_REL_RE = /^\/api\/community-avatar\/[1-9]\d{0,11}\?v=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLIC_AVATAR_ABS_RE = /^https:\/\/[^\s"'<>]+\/api\/community-avatar\/[1-9]\d{0,11}\?v=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_MIME_RE = /^image\/(png|jpe?g|webp|gif)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

export function findAvatarPreset(id) {
  return PRESET_MAP.get(String(id || '')) || null;
}

export function defaultDisplayName(uid) {
  return Number.isInteger(uid) && uid > 0 ? `用户 #${uid}` : '';
}

export function effectiveDisplayName(displayName, uid) {
  return normalizeDisplayName(displayName) || defaultDisplayName(uid);
}

export function isDefaultDisplayName(displayName, uid) {
  const clean = normalizeDisplayName(displayName);
  if (!clean) return true;
  const fallback = defaultDisplayName(uid);
  return Boolean(fallback && clean === fallback);
}

export function normalizeDisplayName(value) {
  return String(value == null ? '' : value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function validateDisplayName(value) {
  const raw = String(value == null ? '' : value);
  if (CONTROL_RE.test(raw.replace(/[\r\n\t]/g, ''))) {
    return { ok: false, value: '', length: 0, error: uiText('名称不能包含特殊控制字符') };
  }
  const normalized = normalizeDisplayName(raw);
  const length = [...normalized].length;
  if (length > PROFILE_LIMITS.maxNameLength) {
    return { ok: false, value: normalized, length, error: uiMsg('名称最多 {0} 个字', PROFILE_LIMITS.maxNameLength) };
  }
  const comparable = normalized.replace(DEFAULT_IGNORABLE_RE, '').normalize('NFKC');
  if (RESERVED_DEFAULT_NAME_RE.test(comparable)) {
    return { ok: false, value: normalized, length, error: uiText('「用户 #数字」为系统默认名称，留空即可恢复默认') };
  }
  return { ok: true, value: normalized, length, error: '' };
}

export function validateAuthorUrl(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return { ok: true, value: '', error: '' };
  try {
    const url = new URL(raw);
    if (['https:', 'http:'].includes(url.protocol) && url.hostname && !url.username && !url.password) {
      const canonical = url.href;
      if (canonical.length > PROFILE_LIMITS.maxAuthorUrlLength) {
        return { ok: false, value: '', error: uiMsg('创作者主页最多 {0} 个字符', PROFILE_LIMITS.maxAuthorUrlLength) };
      }
      return { ok: true, value: canonical, error: '' };
    }
  } catch {}
  return { ok: false, value: '', error: uiText('请填写完整的 http:// 或 https:// 创作者主页') };
}

export function isSafeAvatarSrc(src) {
  if (typeof src !== 'string' || !src) return false;
  if (DATA_IMAGE_RE.test(src)) return src.length <= PROFILE_LIMITS.maxAvatarDataUrlBytes;
  return SAFE_HTTP_AVATAR_RE.test(src) || SAFE_REL_AVATAR_RE.test(src);
}

export function isSafePublicAvatarSrc(src) {
  return typeof src === 'string' && (PUBLIC_AVATAR_REL_RE.test(src) || PUBLIC_AVATAR_ABS_RE.test(src));
}

export function normalizePublicAvatar(avatar) {
  if (!avatar || typeof avatar !== 'object') return null;
  if (avatar.kind === 'preset') {
    const preset = findAvatarPreset(avatar.preset);
    return preset ? { kind: 'preset', preset: preset.id } : null;
  }
  if (avatar.kind === 'image' && isSafePublicAvatarSrc(avatar.src)) {
    return { kind: 'image', src: avatar.src };
  }
  return null;
}

export function normalizeAvatar(avatar) {
  if (!avatar) return null;
  if (typeof avatar === 'string') {
    if (avatar.startsWith('preset:')) {
      const preset = findAvatarPreset(avatar.slice(7));
      return preset ? { kind: 'preset', preset: preset.id } : null;
    }
    return isSafeAvatarSrc(avatar) ? { kind: 'image', src: avatar } : null;
  }
  if (typeof avatar !== 'object') return null;
  if (avatar.kind === 'preset') {
    const preset = findAvatarPreset(avatar.preset);
    return preset ? { kind: 'preset', preset: preset.id } : null;
  }
  if (avatar.kind === 'image' && isSafeAvatarSrc(avatar.src)) {
    return { kind: 'image', src: avatar.src };
  }
  return null;
}

export function avatarEquals(left, right) {
  const a = normalizeAvatar(left);
  const b = normalizeAvatar(right);
  if (!a && !b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind === 'preset' ? a.preset === b.preset : a.src === b.src;
}

export function avatarInitial(displayName, uid, emailMasked = '') {
  const cleanName = normalizeDisplayName(displayName);
  if (cleanName) {
    const first = [...cleanName][0];
    return /^[a-z]$/.test(first) ? first.toUpperCase() : first;
  }
  if (Number.isInteger(uid) && uid > 0) return '用';
  const emailChar = String(emailMasked || '').trim().match(/[A-Za-z0-9]/);
  if (emailChar) return emailChar[0].toUpperCase();
  return 'A';
}

export function displayIdentity(user, fallbackEmail = '') {
  const name = normalizeDisplayName(user?.displayName || '');
  const uid = Number.isInteger(user?.uid) && user.uid > 0 ? user.uid : null;
  const fallbackName = defaultDisplayName(uid);
  const effective = name || fallbackName;
  const email = String(user?.emailMasked || fallbackEmail || '');
  return {
    primary: effective || email,
    secondary: effective ? email : '',
    hasCustomName: Boolean(name),
    hasDefaultName: !name && Boolean(fallbackName),
    displayName: name,
    effectiveName: effective,
    defaultName: fallbackName,
    emailMasked: email,
  };
}

function safeStorage(storage) {
  try { return storage || globalThis.localStorage || null; } catch { return null; }
}

function readAllLocalProfiles(storage) {
  try {
    const raw = safeStorage(storage)?.getItem(ACCOUNT_PROFILE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeAllLocalProfiles(map, storage) {
  const store = safeStorage(storage);
  if (!store) return false;
  const entries = Object.entries(map);
  if (!entries.length) {
    try { store.removeItem(ACCOUNT_PROFILE_KEY); } catch {}
    return true;
  }
  try {
    store.setItem(ACCOUNT_PROFILE_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

export function readLocalProfile(userId, storage) {
  if (typeof userId !== 'string' || !userId) return null;
  const entry = readAllLocalProfiles(storage)[userId];
  if (!entry || typeof entry !== 'object') return null;
  const nameCheck = validateDisplayName(entry.displayName || '');
  // 上限曾是 24 字，本机已存的超长名称截短保留，不整个丢掉。
  const displayName = nameCheck.ok ? nameCheck.value
    : nameCheck.length > PROFILE_LIMITS.maxNameLength
      ? (() => {
        const sliced = [...nameCheck.value].slice(0, PROFILE_LIMITS.maxNameLength).join('').trim();
        return validateDisplayName(sliced).ok ? sliced : '';
      })()
      : '';
  const avatar = normalizeAvatar(entry.avatar);
  const urlCheck = validateAuthorUrl(entry.authorUrl || '');
  const authorUrl = urlCheck.ok ? urlCheck.value : '';
  if (!displayName && !avatar && !authorUrl) return null;
  return { displayName, avatar, authorUrl, updatedAt: Number(entry.updatedAt) || 0 };
}

export function writeLocalProfile(userId, { displayName = '', avatar = null, authorUrl = '' } = {}, storage) {
  if (typeof userId !== 'string' || !userId) return { ok: false, error: uiText('未识别账号') };
  const nameCheck = validateDisplayName(displayName);
  if (!nameCheck.ok) return { ok: false, error: nameCheck.error };
  const normalizedAvatar = normalizeAvatar(avatar);
  if (avatar && !normalizedAvatar) return { ok: false, error: uiText('头像格式不支持或体积超出上限') };
  const urlCheck = validateAuthorUrl(authorUrl);
  if (!urlCheck.ok) return { ok: false, error: urlCheck.error };
  const map = readAllLocalProfiles(storage);
  if (!nameCheck.value && !normalizedAvatar && !urlCheck.value) {
    delete map[userId];
  } else {
    map[userId] = {
      displayName: nameCheck.value,
      avatar: normalizedAvatar,
      authorUrl: urlCheck.value,
      updatedAt: Date.now(),
    };
  }
  const saved = writeAllLocalProfiles(map, storage);
  if (!saved) return { ok: false, error: uiText('头像未保存：浏览器存储空间不足，换一张小图或改用预设色卡') };
  return { ok: true, profile: { displayName: nameCheck.value, avatar: normalizedAvatar, authorUrl: urlCheck.value } };
}

export function clearLocalProfile(userId, storage) {
  if (typeof userId !== 'string' || !userId) return;
  const map = readAllLocalProfiles(storage);
  if (!Object.prototype.hasOwnProperty.call(map, userId)) return;
  delete map[userId];
  writeAllLocalProfiles(map, storage);
}

// 合并服务端账号与本机预览资料：服务端一旦返回 displayName / avatar / authorUrl 字段即以服务端为准。
// 合并结果自己也带这些字段；profileSource 为 local / default 的对象再次合并时要重新读本机，
// 否则保存后的当前页和其它标签页只能拿到旧资料。
export function mergeUserProfile(user, storage) {
  if (!user || typeof user !== 'object') return user;
  const mergedLocally = user.profileSource === 'local' || user.profileSource === 'default';
  const hasServerName = !mergedLocally && typeof user.displayName === 'string';
  const hasServerAvatar = !mergedLocally && (Object.prototype.hasOwnProperty.call(user, 'avatar')
    || Object.prototype.hasOwnProperty.call(user, 'avatarUrl'));
  const hasServerAuthorUrl = !mergedLocally && typeof user.authorUrl === 'string';
  const local = readLocalProfile(user.id, storage);

  const rawName = hasServerName ? user.displayName : (local?.displayName || '');
  const nameCheck = validateDisplayName(rawName);
  const displayName = nameCheck.ok ? nameCheck.value : '';

  const rawAvatar = hasServerAvatar
    ? (user.avatar ?? user.avatarUrl ?? null)
    : (local?.avatar ?? null);
  const avatar = normalizeAvatar(rawAvatar);

  const rawAuthorUrl = hasServerAuthorUrl ? user.authorUrl : (local?.authorUrl || '');
  const urlCheck = validateAuthorUrl(rawAuthorUrl);
  const authorUrl = urlCheck.ok ? urlCheck.value : '';

  const profileSource = (hasServerName || hasServerAvatar || hasServerAuthorUrl)
    ? 'server'
    : (local ? 'local' : 'default');

  return { ...user, displayName, avatar, authorUrl, profileSource };
}

/* ---------- 浏览器端图片读取与正方形 Canvas 裁剪 ---------- */

export function clampCropState(imgWidth, imgHeight, { zoom = 1, offsetX = 0, offsetY = 0 } = {}) {
  const safeZoom = Math.min(PROFILE_LIMITS.maxZoom, Math.max(PROFILE_LIMITS.minZoom, Number(zoom) || 1));
  const baseScale = Math.max(1 / Math.max(1, imgWidth), 1 / Math.max(1, imgHeight));
  const scaledW = imgWidth * baseScale * safeZoom;
  const scaledH = imgHeight * baseScale * safeZoom;
  // offsetX / offsetY 以裁剪框边长（归一化 1.0）为单位，限制图像绝不露白边
  const maxX = Math.max(0, (scaledW - 1) / 2);
  const maxY = Math.max(0, (scaledH - 1) / 2);
  return {
    zoom: safeZoom,
    offsetX: Math.min(maxX, Math.max(-maxX, Number(offsetX) || 0)) || 0,
    offsetY: Math.min(maxY, Math.max(-maxY, Number(offsetY) || 0)) || 0,
  };
}

export function loadAvatarImageFile(file) {
  if (!file) return Promise.reject(new Error(uiText('未选择图片')));
  const typeOk = IMAGE_MIME_RE.test(file.type || '') || IMAGE_EXT_RE.test(file.name || '');
  if (!typeOk) return Promise.reject(new Error(uiText('仅支持 PNG、JPG、WebP 或 GIF 图片')));
  if (file.size > PROFILE_LIMITS.maxAvatarSourceBytes) {
    return Promise.reject(new Error(uiText('原图超过 5 MB，换一张较小的图片')));
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const finish = () => URL.revokeObjectURL(url);
    img.onload = () => {
      finish();
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (!width || !height) { reject(new Error(uiText('图片无法读取，换一张重试'))); return; }
      resolve({ img, width, height });
    };
    img.onerror = () => { finish(); reject(new Error(uiText('图片损坏或格式不受支持，换一张重试'))); };
    img.src = url;
  });
}

function drawCroppedToContext(ctx, size, img, width, height, state, background = '') {
  const clamped = clampCropState(width, height, state);
  const baseScale = size / Math.min(width, height);
  const drawW = width * baseScale * clamped.zoom;
  const drawH = height * baseScale * clamped.zoom;
  const x = (size - drawW) / 2 + clamped.offsetX * size;
  const y = (size - drawH) / 2 + clamped.offsetY * size;
  ctx.clearRect(0, 0, size, size);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, size, size);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, x, y, drawW, drawH);
  return clamped;
}

export function drawAvatarCropCanvas(canvas, img, width, height, state) {
  if (!canvas) return clampCropState(width, height, state);
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
  const cssSize = canvas.clientWidth || 196;
  const pixelSize = Math.round(cssSize * dpr);
  if (canvas.width !== pixelSize || canvas.height !== pixelSize) {
    canvas.width = pixelSize;
    canvas.height = pixelSize;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return clampCropState(width, height, state);
  return drawCroppedToContext(ctx, pixelSize, img, width, height, state);
}

export function exportCroppedAvatar(img, width, height, state) {
  const size = PROFILE_LIMITS.avatarOutputSize;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(uiText('浏览器不支持头像裁剪'));
  // 清空画布后再铺中性底色，以防透明 PNG 导出 JPEG 时变黑
  drawCroppedToContext(ctx, size, img, width, height, state, '#181a24');

  const tries = [
    ['image/webp', 0.86],
    ['image/webp', 0.74],
    ['image/jpeg', 0.86],
    ['image/jpeg', 0.72],
    ['image/jpeg', 0.6],
  ];
  let best = '';
  let bestMime = 'image/jpeg';
  for (const [mime, quality] of tries) {
    const dataUrl = canvas.toDataURL(mime, quality);
    if (!dataUrl.startsWith(`data:${mime};base64,`)) continue;
    best = dataUrl;
    bestMime = mime;
    if (dataUrl.length <= PROFILE_LIMITS.maxAvatarDataUrlBytes) break;
  }
  if (!best || best.length > PROFILE_LIMITS.maxAvatarDataUrlBytes) {
    throw new Error(uiText('裁出的头像仍过大，缩小缩放或换一张较简洁的图片'));
  }
  const base64 = best.slice(best.indexOf(',') + 1);
  const bytes = Math.floor(base64.length * 0.75);
  return { dataUrl: best, bytes, mime: bestMime, width: size, height: size };
}
