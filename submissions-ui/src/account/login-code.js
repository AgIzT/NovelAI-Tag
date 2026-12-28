import { t as uiText } from '@site/app/ui-language.js';
import { AccountError, requestCode } from '@site/app/account-client.js';

/* 人机验证：服务端第一次回「需要验证」时带回站点密钥，记在本标签页里，之后发登录码前先拿凭证。
   用「需要时才显示」：多数人看不到任何东西，可疑时登录框里出现勾选。 */
const HUMAN_KEY_STORAGE = 'fadian-human-check-key';
let humanSiteKey = (() => { try { return sessionStorage.getItem(HUMAN_KEY_STORAGE) || ''; } catch { return ''; } })();
let turnstileReady = null;

function loadTurnstile() {
  turnstileReady ||= new Promise((resolve, reject) => {
    if (globalThis.turnstile) { resolve(globalThis.turnstile); return; }
    const failed = () => { turnstileReady = null; reject(new AccountError('HUMAN_CHECK_LOAD', uiText('人机验证没加载出来，换个网络或节点后重试'))); };
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => (globalThis.turnstile ? resolve(globalThis.turnstile) : failed());
    script.onerror = failed;
    document.head.append(script);
  });
  return turnstileReady;
}

export function prepareVerification() {
  if (humanSiteKey) loadTurnstile().catch(() => {});
}

async function humanToken(box, signal) {
  const turnstile = await loadTurnstile();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    box.replaceChildren();
    box.hidden = false;
    let widget;
    function done() {
      signal.removeEventListener('abort', cancel);
      try { if (widget != null) turnstile.remove(widget); } catch {}
      box.hidden = true;
    }
    function cancel() { done(); reject(signal.reason); }
    signal.addEventListener('abort', cancel, { once: true });
    try {
      widget = turnstile.render(box, {
        sitekey: humanSiteKey, action: 'account-code', appearance: 'interaction-only', language: 'zh-cn',
        callback: token => { done(); resolve(token); },
        'error-callback': () => { done(); reject(new AccountError('HUMAN_CHECK_FAILED', uiText('人机验证没通过，换个网络或节点后重试'))); },
        'expired-callback': () => turnstile.reset(widget),
      });
    } catch (error) { done(); reject(error); }
  });
}

export async function sendLoginCode(email, box, signal) {
  async function attempt() {
    signal.throwIfAborted();
    const options = humanSiteKey ? { turnstileToken: await humanToken(box, signal) } : {};
    signal.throwIfAborted();
    return requestCode(email, 'login', options);
  }
  try {
    return await attempt();
  } catch (failure) {
    if (signal.aborted || !['HUMAN_CHECK_REQUIRED', 'HUMAN_CHECK_FAILED'].includes(failure.code) || !failure.siteKey) throw failure;
    humanSiteKey = failure.siteKey;
    try { sessionStorage.setItem(HUMAN_KEY_STORAGE, humanSiteKey); } catch {}
    return attempt();
  }
}
