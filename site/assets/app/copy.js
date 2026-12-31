import { uiMsg } from './ui-language.js';
import { t as uiText } from './ui-language.js';
import { state } from './state.js';
import { toast } from './feedback.js';
import { recordSiteEvent } from './site-analytics.js';
import { cardSource, recordCard } from './card-activity.js';
import { recordRecentEntry, saveBrowseStateNow } from './history.js';
import { writeClipboardText } from './clipboard.js';
import { showClipboardFallback } from './clipboard-fallback.js';
import { formatCopyText } from './nai-sd.js';
import { markCopyButton, playCopySample } from './copy-fx.js';
import { relayTossTarget } from './tag-relay-rail.js';
import { prepareCopiedEntry, prepareCopiedFragment, recordPreparedCopiedEntry, relayInbox } from './tag-relay-store.js';
import { snapshotLocked } from './tag-relay-snapshot.js';
import { isEntryAccessBlocked, isR18gEntry, showNsfwLockedHint, showR18gLockedHint } from './access.js';
import { findCodexMeta } from './data.js';
import { namedEntry } from './entry-links.js';

export { fmtSdWeight, naiToSd } from './nai-sd.js';

const copiedClassTimers = new WeakMap();

function replayCopiedClass(node) {
  const previous = copiedClassTimers.get(node);
  if (previous) {
    clearTimeout(previous);
    node.classList.remove('copied');
    void node.offsetWidth; // 同一节点连点时强制重新建立采样环 / tag 扫光动画
  }
  node.classList.add('copied');
  const timer = setTimeout(() => {
    if (copiedClassTimers.get(node) !== timer) return;
    node.classList.remove('copied');
    copiedClassTimers.delete(node);
  }, 600);
  copiedClassTimers.set(node, timer);
}

/* 一键复制与卡片预览共用：主正向 + 各角色正向。
   普通模式保留角色标记并分段，SD 模式合并正文、去掉标记。
   角色负面只走分块或「全部」，绝不混入正向。 */
export function entryPromptText(e, { sdMode = state.sdMode } = {}) {
  const parts = [String(e?.tags || '').trim()];
  for (const [index, item] of (e?.characterPrompts || []).entries()) {
    const prompt = String(item?.prompt || '').trim();
    if (!prompt) continue;
    const label = String(item?.label || '').trim() || `char${index + 1}`;
    parts.push(sdMode ? prompt : `${label}:\n${prompt}`);
  }
  return parts.filter(Boolean).join(sdMode ? '\n' : '\n\n');
}

export function combinedPromptLabel(e) {
  const prompts = e?.characterPrompts || [];
  const parts = [uiText('正向')];
  if (prompts.length) parts.push(uiText('角色词'));
  // 角色级负面（所长两本里 character N uc 拆出来的那批）也要在文案里认账
  if (String(e?.negative || '').trim() || prompts.some(item => String(item?.negative || '').trim())) {
    parts.push(uiText('负面'));
  }
  return parts.join('+');
}

/* copied 是真正写进剪贴板的那份，默认就是词条本身；带上服装时是接好的整条（entry-links.js 的 withParts），
   最近浏览和阅读位置仍记在词条上。 */
export async function copyEntry(e, node, copied = namedEntry(e)) {
  recordRecentEntry(e);
  saveBrowseStateNow(e?.id, e);
  const text = entryPromptText(copied);
  const negative = String(copied.negative || '').trim();
  const charCount = (copied.characterPrompts || []).length;
  // 提示这条含角色词：既解释「为什么比卡片上看到的多」，也引导想精确填槽的人去开灯箱
  const charNote = charCount ? uiMsg('（含 {0} 组角色词）', charCount) : '';
  const message = `${uiText(negative ? '已复制正向' : '已复制')}${charNote}：${copied.title}`;
  return copyText(text, message, node, {
    entry: copied,
    sampleLabel: '已复制正向',
    fragment: { text, channel: 'positive', scope: 'merged-positive' },
    followUp: negative ? {
      label: '再复制负面',
      text: copied.negative,
      message: `${uiText('已复制负面')}：${copied.title}`,
      fragment: { text: copied.negative, channel: 'negative', scope: 'negative' },
    } : null,
  });
}

/* 快照建不出来时的实时判定探针。只取分级要用的四个字段，**不整份展开 entry**：
   走到这条路径就说明 snapshotEntry 刚刚在 `{...entry}` 上抛过异常，再展开一次只会再炸。
   codexId 在这里就冻住（和快照同一时刻），之后的 await 期间换法典也不影响本次判定。 */
function accessProbe(entry) {
  try {
    return {
      rating: entry?.rating,
      level: entry?.level,
      path: Array.isArray(entry?._srcPath) ? entry._srcPath : (entry?.path || []),
      codexId: String(entry?._srcCodexId || state.codex?.id || '').trim(),
    };
  } catch {
    return null;   // 连字段都读不出来 → 判不了 → 交给下面按锁定处理
  }
}

/* snapshotLocked 的实时对应物，口径必须与 snapshotEntry + snapshotLocked 一致：
   词条自身的 rating / level 与 r18g 路径（复用 access.js 同一套判定），
   外加整本 NSFW 标记（快照是靠 codexId 回查 meta 拿到的，这里同样回查）。
   ⚠ 判不出来一律算「锁定」——这条路径本身就是异常兜底，不能再吞一次异常放行。 */
function probeLocked(probe) {
  if (!probe) return true;
  try {
    if (isEntryAccessBlocked(probe)) return true;
    return findCodexMeta(probe.codexId)?.nsfw === true && !state.allowNsfw;
  } catch {
    return true;
  }
}

/* 芯片默认取 toast 的前半句：「已复制正向（含 2 组角色词）：标题」→「已复制正向」，
   各入口不必再各传一份标签；拿不到就只写「已复制」，不冒充正向。 */
function sampleLabelFrom(message) {
  const head = String(message || '').split('：')[0].split('（')[0].trim();
  return head.startsWith('已复制') ? head : '已复制';
}

/* 第一次存进中转站时说一句去向，只说一次。标记写不进去就不说，免得每次都说；
   素材里已有别的条目说明用过中转站，只记标记。 */
const RELAY_INTAKE_HINT_KEY = 'fadian-relay-intake-hint-v1';
function isFirstIntake() {
  try {
    if (localStorage.getItem(RELAY_INTAKE_HINT_KEY)) return false;
    localStorage.setItem(RELAY_INTAKE_HINT_KEY, '1');
    return relayInbox().length <= 1;
  } catch {
    return false;
  }
}

export async function copyText(text, message, node, options = {}) {
  const workId = options.entry?.communityId || options.accessEntry?.communityId || options.workId;
  const cardRef = options.cardRef || cardSource(options.entry || options.accessEntry);
  /* 词条归属必须在任何 await 之前冻住；否则剪贴板授权等待期间切换法典，
     snapshotEntry 会读到新的 state.codex，把刚复制的旧词条挂到错误书下。 */
  const relaySnapshot = options.relaySnapshot || (options.entry
    ? (options.fragment ? prepareCopiedFragment(options.entry, options.fragment) : prepareCopiedEntry(options.entry))
    : null);
  const followUpSnapshot = options.followUp?.fragment && options.entry
    ? prepareCopiedFragment(options.entry, options.followUp.fragment)
    : null;
  /* 有些复制仍归属于一条词条、却不应入库（例如图片的 raw tag）。用
     accessEntry 复用同一份冻结分级快照，而不是把它伪装成没有来源的普通文本。 */
  const accessSnapshot = relaySnapshot
    || (options.accessEntry ? prepareCopiedEntry(options.accessEntry) : null)
    || options.accessSnapshot
    || null;
  /* ⚠ 快照建不出来时必须 fail closed。prepareCopiedEntry 会吞掉异常返回 null，而
     accessAllowed 里 `accessSnapshot &&` 对 null 是**整条跳过**的——语义就从「不知道」
     滑成了「放行」。卡片复制（masonry 的复制负面 / 全部）唯一的分级守卫就是这份快照，
     一滑掉就是完全无守卫。
     这里退回实时判定而不是直接拒绝整次复制：null 只说明快照层出了异常（多半是
     state.codexes 尚未就绪之类的内部错误），普通词条不该被连坐；受限词条照样拦住，
     强度与快照相同，判不出来的一律算锁定。 */
  const liveGateEntry = accessSnapshot ? null : (options.entry || options.accessEntry || null);
  const liveGate = liveGateEntry ? accessProbe(liveGateEntry) : null;
  const accessAllowed = () => {
    if (accessSnapshot && snapshotLocked(accessSnapshot)) return false;
    if (liveGateEntry && probeLocked(liveGate)) return false;
    if (typeof options.accessGuard !== 'function') return true;
    try { return options.accessGuard() !== false; }
    catch { return false; }
  };
  const showAccessBlocked = () => {
    if (typeof options.onAccessBlocked === 'function') {
      options.onAccessBlocked();
      return;
    }
    const r18g = accessSnapshot
      ? accessSnapshot.access?.r18g === true
      : Boolean(liveGate && isR18gEntry(liveGate));
    if (r18g && !state.allowR18g) showR18gLockedHint();
    else showNsfwLockedHint();
  };
  if (!accessAllowed()) {
    showAccessBlocked();
    return { ok: false, blocked: true };
  }
  const formatted = formatCopyText(text, {
    sdMode: state.sdMode,
    convert: options.convert !== false,
  });
  const result = await writeClipboardText(formatted.text, {
    ...(options.clipboardOptions || {}),
    canWrite: accessAllowed,
  });
  if (!result.ok) {
    if (result.blocked) {
      showAccessBlocked();
      return result;
    }
    recordSiteEvent('frontend_error', 'clipboard');
    let manualFallbackShown = false;
    if (options.manualFallback !== false && accessAllowed()) {
      try {
        manualFallbackShown = showClipboardFallback(formatted.text, {
          trigger: node || globalThis.document?.activeElement,
        });
      } catch {
        // A broken overlay must not resurrect the old false-success path.
      }
    } else if (!accessAllowed()) {
      showAccessBlocked();
      return { ...result, blocked: true, manualFallbackShown: false };
    }
    toast(
      manualFallbackShown
        ? uiText('自动复制未成功，已打开手动复制面板')
        : uiText('自动复制未成功，长按或手动选中文本复制'),
      '!',
    );
    return { ...result, converted: formatted.converted, manualFallbackShown };
  }

  recordSiteEvent('copy_success', options.promptCopy === true || options.entry || options.accessEntry || options.relaySnapshot
    || options.fragment || options.expectRelayIntake ? 'prompt' : 'text');
  if (workId) document.dispatchEvent(new CustomEvent('community:prompt-copied', { detail: workId }));
  else recordCard(cardRef);
  if (node) {
    replayCopiedClass(node);
  }
  // 从按钮复制时按钮自己打勾；芯片只在要抛进中转站时出现，不再在按钮上方重复说一遍
  const markedInPlace = markCopyButton(node);
  /* 「采样」反馈严格排在剪贴板写入成功之后：失败路径走的是上面的手动复制面板，不该有庆祝动作 */
  /* 复制即入库，就在这里：
     ① 排在上面的失败早退之后 —— 没真复制到就不入库，手动兜底面板那条路也天然排除；
     ② opt-in —— 不传 entry 就不入库，分享链接与所有非词条复制天然免疫；
     ③ 排在 playCopySample **之前** —— 芯片要不要抛向中转站，取决于这次到底存没存进去，
        存失败了还演一遍「收走了」就是撒谎。写盘代价是 50 条快照的 stringify，约 1ms，可以忍。 */
  const intake = relaySnapshot ? await recordPreparedCopiedEntry(relaySnapshot) : false;
  playCopySample(node, formatted.text, uiText(options.sampleLabel || sampleLabelFrom(message)), {
    flyTo: intake ? relayTossTarget() : null,
    count: options.sampleCount !== false,
    inPlace: markedInPlace,
  });
  const followUp = options.followUp;
  const action = followUp?.label && String(followUp.text || '').trim()
    ? {
      label: uiText(followUp.label),
      duration: 5_000,
      onClick: () => copyText(followUp.text, followUp.message || uiText('已复制负面'), node, {
        sampleLabel: '已复制负面',
        accessSnapshot, workId, cardRef,
        relaySnapshot: followUpSnapshot,
        expectRelayIntake: Boolean(followUp.fragment && options.entry),
      }),
    }
    : null;
  /* 看 options.entry 而不是 relaySnapshot：快照压根没建出来也是「没入库」，
     用户点的是词条复制，中转站里却什么都没多，这件事必须说出来。 */
  const intakeFailed = Boolean(options.entry || options.relaySnapshot || options.expectRelayIntake) && !intake;
  /* 带「再复制负面」的提示只有一行，标题在前会把后半句挤没，所以要交代中转站的那两种情况不带标题 */
  const suffix = formatted.converted ? uiText('（SD 格式）') : '';
  const brief = message.split('：')[0];
  toast(
    intakeFailed ? brief + suffix + uiText('；未存入中转站，再复制一次重试')
      : intake && isFirstIntake() ? brief + suffix + uiText('，已存入中转站')
        : `${message}${suffix}`,
    intakeFailed ? '!' : '✓',
    action,
  );
  return { ...result, converted: formatted.converted, manualFallbackShown: false };
}

export function combinedPrompt(e) {
  const sections = [];
  if (String(e.tags || '').trim()) sections.push(String(e.tags).trim());
  for (const item of e.characterPrompts || []) {
    if (String(item.prompt || '').trim()) {
      sections.push(`${item.label || 'char'}:\n${String(item.prompt).trim()}`);
    }
  }
  if (String(e.negative || '').trim()) sections.push(`Negative:\n${String(e.negative).trim()}`);
  for (const item of e.characterPrompts || []) {
    if (String(item.negative || '').trim()) {
      sections.push(`${item.label || 'char'} Negative:\n${String(item.negative).trim()}`);
    }
  }
  return sections.join('\n\n');
}
