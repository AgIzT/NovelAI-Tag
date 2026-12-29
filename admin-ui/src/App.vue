<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import { bus } from './bus.js';
import { S, D, resetState } from './state.js';
import { notice, toast } from './ui.js';
import { adminApi, clearToken, handleUnauthorized, sessionId, manageDevice, takePreviousLogin, v2 } from './api.js';
import { unsaved, resetQueue } from './queue.js';
import { clearMedia, original } from './media.js';
import { resetParamsCheck } from './params-check.js';
import { pages, knownPage, route } from './routes.js';
import { openAccount } from './pages/accounts.js';
import { openSub, cancelOpen } from './pages/review.js';
import * as drawer from './pages/drawer.js';
import * as link from './pages/link-dialog.js';
import * as merge from './pages/merge-dialog.js';
import * as uid from './pages/uid-dialog.js';
import { refreshOverview } from './pages/overview.js';
import { openFeedback } from './pages/feedback.js';
import Login from './shell/Login.vue';
import Navigation from './shell/Navigation.vue';
import KeyHelp from './shell/KeyHelp.vue';
import GlobalSearch from './shell/GlobalSearch.vue';
import SaveStatus from './shell/SaveStatus.vue';
import Icon from './shared/Icon.vue';
import PickBar from './pages/PickBar.vue';
import MergeDialog from './pages/MergeDialog.vue';
import LinkDialog from './pages/LinkDialog.vue';
import UidDialog from './pages/UidDialog.vue';
import SubmissionDrawer from './pages/SubmissionDrawer.vue';
import OriginalViewer from './shared/OriginalViewer.vue';

const page = computed(() => pages[S.page]);
const phase = ref('loading');
const message = ref('');
const search = ref(null);
const saves = ref(null);
const help = ref(null);
const nav = ref(null);
const darkMode = ref(document.body.classList.contains('dark'));
const navLabel = computed(() => nav.value?.mobile ? '打开导航' : nav.value?.expanded ? '收起侧栏' : '展开侧栏');

function leave() {
  cancelOpen();
  page.value.unmount?.();
  merge.close();
  drawer.close();
  link.close();
  uid.close();
  original.value = null;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
}

function showLogin(error = '') {
  if (phase.value === 'ready') leave();
  phase.value = 'login';
  message.value = error;
  clearMedia();
  resetParamsCheck();
  resetQueue();
  resetState();
  toast('');
}


let deviceChanges = null;

async function enter(password, remember = false) {
  const previous = takePreviousLogin();
  const supplied = password ?? previous;

  phase.value = 'loading';
  message.value = '';
  const session = sessionId();
  try {
    if (supplied) {
      await manageDevice('login', supplied, remember);
      if (session !== sessionId()) return;
    }
    const data = supplied ? await v2('overview') : await adminApi('/api/admin/device');
    if (session !== sessionId()) return;
    if (data.signedIn === false) return showLogin();
    D.overview = data;
    S.page = route();
    phase.value = 'ready';
    if (S.page !== 'overview') page.value.load?.();
  } catch (error) {
    if (session !== sessionId()) return;
    if (error.status === 401) return showLogin(error.message);
    phase.value = error.status === 409 ? 'unavailable' : 'error';
    message.value = error.message;
  }
}

function endLocalSession() {
  clearToken();
  showLogin();
}

async function logout() {
  if (phase.value === 'ready' && unsaved() && !confirm('还有未保存的改动' + (S.picks.size ? '，包括 ' + S.picks.size + ' 篇精选草稿' : '') + '。退出会丢失这些改动，仍然退出？')) return;
  endLocalSession();
  phase.value = 'leaving';
  const session = sessionId();
  try {
    await manageDevice('logout');
    if (session !== sessionId()) return;
    deviceChanges?.postMessage('signed-out');
    showLogin();
  } catch {
    if (session !== sessionId()) return;
    phase.value = 'logout-error';
    message.value = '退出尚未确认，本机登录可能仍有效。请连网后重试。';
  }
}

function go(name, options) {
  if (phase.value !== 'ready') return;
  nav.value?.close();
  const next = knownPage(name);
  if (S.page !== next) {
    leave();
    S.page = next;
    window.scrollTo(0, 0);
  }
  if (location.hash !== '#' + next) history.pushState(null, '', '#' + next);
  search.value?.close();
  page.value.load?.(options);
}

function onHash() {
  if (route() !== S.page) go(route());
}

function toggleTheme() {
  const dark = document.body.classList.toggle('dark');
  darkMode.value = dark;
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  try {
    localStorage.setItem('fadian-dark-mode', dark ? 'dark' : 'light');
    localStorage.setItem('fadian-dark', dark ? '1' : '0');
  } catch {}
}

function keydown(event) {
  if (phase.value !== 'ready' || event.isComposing || event.defaultPrevented || document.querySelector('dialog[open]')) return;
  const target = event.target;
  if (drawer.isOpen()) {
    if (event.key === 'Escape') drawer.close();
    return;
  }
  if (target.closest('input:not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable]') || event.altKey) return;
  if (!event.ctrlKey && !event.metaKey) {
    if (event.key === '/') { event.preventDefault(); search.value?.focus(); return; }
    if (event.key === '?') { help.value?.open(); return; }
  }
  if (!drawer.isOpen()) page.value.key?.(event, event.key.toLowerCase());
}

function outside(event) {
  if (!event.target.closest('.search')) search.value?.close();
  if (!event.target.closest('.savebox')) saves.value?.close();
}

function restored(event) {
  if (event.persisted && phase.value === 'ready') location.reload();
}

Object.assign(bus, { go, openAccount, openSub, openFeedback, refreshOverview });
onMounted(() => {
  handleUnauthorized(error => {
    if (phase.value === 'loading') {
      showLogin('浏览器未能保留登录，请检查本站 Cookie 设置。');
    } else showLogin(error || '后台登录已失效，请重新登录');
  });
  try {
    deviceChanges = new BroadcastChannel('nai-admin-device');
    deviceChanges.onmessage = event => {
      if (event.data === 'signed-out' && phase.value !== 'login') endLocalSession();
    };
  } catch { /* 不支持跨标签通知时，服务端仍逐次核验登录状态。 */ }
  window.addEventListener('pageshow', restored);
  document.addEventListener('click', outside);
  document.addEventListener('keydown', keydown);
  window.addEventListener('popstate', onHash);
  window.addEventListener('hashchange', onHash);
  enter();
});
onBeforeUnmount(() => {
  deviceChanges?.close();
  window.removeEventListener('pageshow', restored);
  document.removeEventListener('click', outside);
  document.removeEventListener('keydown', keydown);
  window.removeEventListener('popstate', onHash);
  window.removeEventListener('hashchange', onHash);
  showLogin();
});
</script>

<template>
  <Login v-if="phase !== 'ready'" :phase="phase" :message="message" @enter="enter" @retry-logout="logout" />
  <template v-else>
    <div class="shell" id="shell" :data-page="S.page" :inert="!!S.drawerId">
      <Navigation ref="nav" @logout="logout" />
      <main class="main">
        <header class="pagehead">
          <button class="tool ui-press nav-toggle" :aria-label="navLabel" :title="navLabel" aria-controls="adminNav"
                  :aria-expanded="nav?.expanded" @click="nav.toggle()"><Icon :name="nav?.mobile ? 'menu' : 'panel'" /></button>
          <h1 id="pageTitle">{{ page.title }}</h1>
          <span v-if="page.subtitle" class="sub" id="pageSub">{{ page.subtitle() }}</span>
          <div class="grow"></div>
          <SaveStatus ref="saves" />
          <GlobalSearch ref="search" />
          <button class="tool ui-press" data-act="keys" aria-label="快捷键" title="快捷键 (?)" @click="help.open()"><Icon name="keys" /></button>
          <button class="tool ui-press" data-act="theme" aria-label="深浅色" :title="darkMode ? '切换到浅色' : '切换到深色'"
                  @click="toggleTheme"><Icon :name="darkMode ? 'sun' : 'theme'" /></button>
        </header>
        <div id="page"><component :is="page.component" /></div>
        <PickBar />
      </main>
    </div>
    <SubmissionDrawer />
    <LinkDialog />
    <UidDialog />
    <OriginalViewer />
    <MergeDialog />
    <KeyHelp ref="help" />
    <div class="toast" id="toast" :class="{show: !!notice}" role="status" aria-live="polite">{{ notice }}</div>
  </template>
</template>
