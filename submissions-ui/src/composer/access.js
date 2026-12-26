import { submissionAccountState, loginForSubmissions } from '@site/app/account-slots.js';
import { communitySource } from '@site/app/community-codex.js';
import { state } from '@site/app/state.js';
import { refreshZone, syncIdentity } from './draft.js';

export function createAccess(p, bridge) {
  let zoneRequest = 0;
  function syncZone() {
    p.zoneOpen = communitySource.peekNsfwZone();
    p.campaign = communitySource.peekTopic?.() ?? communitySource.peek()?.topic ?? null;
    if (!p.zoneOpen) zoneRequest++;
    // 分区设置更新不得改变作者选定的投稿范围。未完成的稿子保留原图、文字和返图选择。
    if (p.zone === 'nsfw' && (!p.zoneOpen || !state.allowNsfw)) p.consent = false;
  }
  function syncAccount() {
    syncIdentity(p, submissionAccountState());
    syncZone();
  }
  function openAccess() {
    syncAccount();
    if (!bridge.visible() && !p.files.length && !p.busy && !p.context.returnSourceNsfw) {
      const current = document.body.classList.contains('community-view') && state.communityZone === 'nsfw';
      p.zone = current && p.zoneOpen && state.allowNsfw && p.account.user ? 'nsfw' : 'sfw';
      p.zoneRulesOpen = false;
    }
    const session = p.generation;
    void refreshZone(communitySource, () => { if (p.generation === session) syncZone(); });
  }
  async function login() {
    const session = p.generation;
    try { return await loginForSubmissions(); }
    catch (error) { if (session === p.generation) p.error = error.message; }
  }
  async function pickZone(zone, trigger) {
    const changeClosed = zone === 'sfw' && !p.zoneOpen && p.zone === 'nsfw' && !p.sealed;
    if (!changeClosed && (p.fixed || !p.zoneOpen)) return;
    const request = ++zoneRequest, session = p.generation;
    if (zone === 'sfw') {
      if (p.zone !== zone) { p.consent = false; p.error = ''; }
      p.zone = 'sfw';
      return;
    }
    const user = p.account.user || await login();
    const valid = () => session === p.generation && request === zoneRequest &&
      bridge.visible() && !p.fixed && p.zoneOpen && (!p.account.user || p.account.user.id === user.id);
    if (!user || !valid()) return;
    document.dispatchEvent(new CustomEvent('atlas:request-nsfw', { detail: { trigger, onGranted: () => {
      if (!valid()) return;
      if (p.zone !== 'nsfw') p.consent = false;
      p.zone = 'nsfw';
      p.error = '';
    } } }));
  }
  return { syncAccount, syncZone, openAccess, login, pickZone };
}
