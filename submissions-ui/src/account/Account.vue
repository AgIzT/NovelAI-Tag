<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, nextTick, ref } from 'vue';
import { displayIdentity } from '@site/app/account-profile.js';
import { ATLAS_ICONS } from '@site/app/icons.js';
import { animateUi } from '@site/app/ui-motion.js';
import { useAccount } from './context.js';
import Avatar from '../Avatar.vue';
import Overview from './Overview.vue';
import History from './History.vue';
import Security from './Security.vue';

const { uiText } = panelLanguage('account');
const props = defineProps({ tab: String });
const host = useAccount();
const { model } = host;
const tabs = [
  { key: 'overview', label: uiText('概览与同步'), view: Overview },
  { key: 'history', label: uiText('云端历史'), view: History },
  { key: 'security', label: uiText('安全与注销'), view: Security },
];
const index = ref(Math.max(0, tabs.findIndex(tab => tab.key === props.tab)));
const selected = computed(() => tabs[index.value]);
const identity = computed(() => displayIdentity(model.value.profile, model.value.email));
const details = computed(() => {
  const ts = model.value.user?.createdAt;
  const date = ts ? new Date(ts) : null;
  const label = date && (uiText('注册于') + ' ') + [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  return [identity.value.secondary, label].filter(Boolean);
});
const body = ref(null);
const bar = ref(null);
host.setTab(selected.value.key);

function edit() {
  const tab = selected.value.key;
  host.profile({ back: () => host.account(tab) });
}

async function select(next) {
  bar.value.children[next].focus({ preventScroll: true });
  if (index.value === next) return;
  index.value = next;
  host.setTab(selected.value.key);
  await nextTick();
  if (body.value) animateUi(body.value, [{ opacity: .45, translate: '0 4px' }, { opacity: 1, translate: '0 0' }], { duration: 180 });
}

function navigate(event, i) {
  if (!['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : (i + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  select(next);
}
</script>

<template>
  <header class="acct-modal-head is-profile">
    <div class="acct-head-identity">
      <button class="acct-avatar-trigger ui-press" type="button" data-edit-profile :title="uiText('修改头像与名称')" :aria-label="uiText('修改头像与名称')" @click="edit">
        <Avatar :user="model.profile" size="lg"><span style="display:contents" v-html="ATLAS_ICONS.user"></span></Avatar>
        <span class="acct-avatar-edit-dot" v-html="ATLAS_ICONS.edit"></span>
      </button>
      <div class="acct-head-copy">
        <div class="acct-head-title-row">
          <h2 id="accountModalTitle" :class="{ 'is-mono': !identity.hasCustomName && !identity.hasDefaultName }">{{ identity.primary || uiText('我的账号') }}</h2>
          <span v-if="model.uid" class="ap-tag">{{ model.uid }}</span>
        </div>
        <p v-if="details.length"><template v-for="(part, i) in details" :key="i">{{ i ? ' · ' : '' }}<b v-if="i === 0 && part.includes('@')">{{ part }}</b><span v-else class="acct-date-text">{{ part }}</span></template></p>
      </div>
    </div>
    <div class="acct-head-controls">
      <button class="panel-action is-sm" type="button" data-edit-profile @click="edit">{{ uiText('编辑资料') }}</button>
      <button class="acct-modal-close ui-press" type="button" :aria-label="uiText('关闭')" data-dialog-close @click="host.close">×</button>
    </div>
  </header>
  <div class="acct-modal-body">
    <div ref="bar" class="seg-tabs" role="tablist" :aria-label="uiText('我的账号')" style="--seg-count:3;margin-bottom:14px" :style="{ '--seg-index': index }">
      <button v-for="(tab, i) in tabs" :id="'account-tab-' + tab.key" :key="tab.key" type="button" role="tab"
        aria-controls="accountTabContent" :aria-selected="i === index" :tabindex="i === index ? 0 : -1"
        :data-tab="tab.key" @click="select(i)" @keydown="navigate($event, i)">{{ tab.label }}</button>
    </div>
    <div id="accountTabContent" role="tabpanel" data-tab-body :aria-labelledby="'account-tab-' + selected.key">
      <div :key="selected.key" ref="body"><component :is="selected.view" /></div>
    </div>
  </div>
</template>
