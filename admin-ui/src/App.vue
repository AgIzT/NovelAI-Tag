<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import { bus } from './bus.js';
import { S, D, resetState } from './state.js';
import { notice, toast } from './ui.js';
import { clearToken, handleUnauthorized, sessionId, setToken, token, v2 } from './api.js';
import { pendingSaves, resetQueue } from './queue.js';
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

async function enter(password) {
  if (password !== undefined) setToken(password);
  if (!token()) return showLogin();
  phase.value = 'loading';
  message.value = '';
  const session = sessionId();
  try {
    const data = await v2('overview');
    if (session !== sessionId()) return;
    D.overview = data;
    S.page = route();
    phase.value = 'ready';
    if (S.page !== 'overview') page.value.load?.();
  } catch (error) {
    if (session !== sessionId()) return;
    phase.value = error.status === 409 ? 'unavailable' : 'error';
    message.value = error.message;
  }
}

function logout() {
  const saving = pendingSaves();
  if (saving && !confirm('还有 ' + saving + ' 项改动没保存完，退出后这些改动不会保存。仍然退出？')) return;
  clearToken();
  showLogin();
}

function go(name, options) {
  if (phase.value !== 'ready') return;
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
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  try {
    localStorage.setItem('fadian-dark-mode', dark ? 'dark' : 'light');
    localStorage.setItem('fadian-dark', dark ? '1' : '0');
  } catch {}
}

function keydown(event) {
  if (phase.value !== 'ready' || event.isComposing || event.defaultPrevented || document.querySelector('dialog[open]')) return;
  const target = event.target;
  if (event.key === 'Escape' && drawer.isOpen()) { drawer.close(); return; }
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

Object.assign(bus, { go, openAccount, openSub, openFeedback, refreshOverview });
onMounted(() => {
  handleUnauthorized(error => showLogin(error || '管理口令无效，重新填写后点「进入后台」'));
  document.addEventListener('click', outside);
  document.addEventListener('keydown', keydown);
  window.addEventListener('popstate', onHash);
  window.addEventListener('hashchange', onHash);
  enter();
});
onBeforeUnmount(() => {
  document.removeEventListener('click', outside);
  document.removeEventListener('keydown', keydown);
  window.removeEventListener('popstate', onHash);
  window.removeEventListener('hashchange', onHash);
  showLogin();
});
</script>

<template>
  <Login v-if="phase !== 'ready'" :phase="phase" :message="message" @enter="enter" />
  <template v-else>
    <div class="shell" id="shell">
      <Navigation @logout="logout" @theme="toggleTheme" @keys="help.open()" />
      <main class="main">
        <header class="pagehead">
          <div><h1 id="pageTitle">{{ page.title }}</h1><div class="sub" id="pageSub">{{ page.subtitle?.() }}</div></div>
          <div class="grow"></div>
          <GlobalSearch ref="search" />
          <SaveStatus ref="saves" />
        </header>
        <div id="page"><component :is="page.component" /></div>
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
