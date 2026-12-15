<script setup>
import { computed } from 'vue';
import { D, S, WISH } from '../state.js';
import { when } from '../ui.js';
import { ACTIONS, decide, load, setWall } from './birthday.js';

const b = computed(() => D.birthday);
const list = computed(() => b.value.messages.filter(m => m.status === S.wishTab).sort((a, b) => b.created_at - a.created_at));
const savingWall = computed(() => S.queue.some(job => job.state === 'saving' && job.ids.includes('wall')));
</script>

<template>
  <div v-if="b?.error" class="card empty" role="alert">
    留言没有读出来：{{ b.error }}<div class="more"><button class="btn" @click="load">重新读取</button></div>
  </div>
  <div v-else-if="!b?.loaded" class="card empty" role="status">正在读取…</div>
  <section v-else class="card">
    <div class="card-head birthday-head">
      <div class="tabs">
        <button v-for="(label, key) in WISH" :key="key" class="tab" :data-wtab="key" :class="{on: key === S.wishTab}"
                :aria-pressed="key === S.wishTab" @click="S.wishTab = key">{{ label }}<b>{{ b.counts[key] || 0 }}</b></button>
      </div>
      <span class="grow"></span>
      <label class="switch"><input type="checkbox" data-act="wall" :checked="b.wall" :disabled="savingWall"
             @change="setWall($event.target.checked)">留言墙{{ b.wall ? '开' : '关' }}</label>
    </div>
    <div class="card-body">
      <div v-for="m in list" :key="m.id" class="msg">
        <div><p>{{ m.body }}</p><small>{{ m.name ? m.name + ' · ' : '' }}{{ when(m.created_at) }}{{ m.decided_by && m.decided_by !== 'admin' ? ' · 审核 agent：' + m.decided_by : '' }}</small></div>
        <div class="acts">
          <button v-for="[key, label] in ACTIONS[m.status]" :key="key" class="btn sm" :class="{danger: key === 'rejected' || key === 'hidden'}"
                  :data-wish="m.id" :data-to="key" @click="decide(m.id, key)">{{ label }}</button>
        </div>
      </div>
      <div v-if="!list.length" class="empty">没有{{ WISH[S.wishTab] }}的留言。</div>
      <p v-if="b.messages.length >= 500" class="muted" style="font-size:12px;margin:10px 0 0">只列出今年最近的 500 条。</p>
    </div>
  </section>
</template>
