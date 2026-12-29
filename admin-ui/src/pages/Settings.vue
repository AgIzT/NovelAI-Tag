<script setup>
import { computed } from 'vue';
import { D, MODERATION_MODES } from '../state.js';
import { when } from '../ui.js';
import { bus } from '../bus.js';
import { MODES, AMEND_MODES, ZONE_MODES, change, busy, rerun, rebuild } from './settings.js';

const s = computed(() => D.settings);
const cards = [
  { key: 'moderation', name: 'mod', title: '共创机审', options: MODES },
  { key: 'amend', name: 'amend', title: '已公开作品修改审', options: AMEND_MODES },
  { key: 'zone', name: 'zone', title: '社区绘集 NSFW 区', options: ZONE_MODES },
];
const beat = computed(() => s.value.moderation?.heartbeat);
const selected = key => key === 'zone' ? (s.value.zone.enabled ? 'on' : 'off') : s.value[key].mode;
</script>

<template>
  <div class="two" v-if="s">
    <div class="stack">
      <section class="card">
        <div class="card-head"><h2>模型与服务</h2><span class="grow"></span>
          <button class="btn sm" @click="bus.go('models')">模型管理</button></div>
        <div class="card-body muted">
          <div>常规看图 · {{ !s.moderation?.online?'服务离线':beat?.available?'可用':'不可用' }} {{ beat?.model }}</div>
          <div>NSFW 看图 · {{ !s.moderation?.online?'服务离线':beat?.nsfwAvailable==null?'未单独上报':beat.nsfwAvailable?'可用':'不可用' }} {{ beat?.nsfwModel }}</div>
          <div>文字修改审 · {{ !s.moderation?.online?'服务离线':beat?.editAvailable==null?'未单独上报':beat.editAvailable?'可用':'不可用' }} {{ beat?.editModel }}</div>
        </div>
      </section>
      <section v-for="{key, name, title, options} in cards" :key="key" class="card">
        <div class="card-head">
          <h2>{{ title }}</h2><span class="grow"></span>
          <template v-if="s[key]">
            <template v-if="key === 'zone'">
              <span v-if="s.zone.serverReady" class="chip green dot">机审认得 NSFW 区规则</span>
              <span v-else class="chip amber dot">机审服务未升级 · NSFW 稿人工审核</span>
            </template>
            <template v-else>
              <template v-if="key === 'moderation' && s.moderation.online">
                <span v-if="beat?.blocked" class="chip amber dot">每日自检没过 · 自动处理暂停</span>
                <span v-else-if="beat?.available === false" class="chip amber dot">常规看图不可用</span>
              </template>
              <span class="chip dot" :class="s[key].online ? 'green' : 'red'">{{ s[key].online ? '服务在线' : '服务离线' }}{{ key === 'moderation' && beat?.at ? ' · ' + when(beat.at) : '' }}</span>
            </template>
          </template>
        </div>
        <div class="card-body">
          <p v-if="s[key + 'Error']" role="alert" style="margin:0;color:var(--danger-text)">设置没有读出来：{{ s[key + 'Error'] }}</p>
          <template v-else-if="s[key]">
            <div class="modes">
              <label class="mode" v-for="[value, text, description] in options" :key="value">
                <input type="radio" :name="name" :value="value" :checked="selected(key) === value" :disabled="busy(key)" @change="change(key, value)">
                <span><b>{{ description ? text : MODERATION_MODES[value] }}</b><small>{{ description || text }}</small></span>
              </label>
            </div>
            <div v-if="key === 'moderation'" style="display:flex;align-items:center;gap:12px;margin-top:14px">
              <span style="flex:1">因中转站断线转人工：{{ s.relayHeld || 0 }} 篇
                <template v-if="s.relayHeld && s.moderation.mode === 'off'"><br><small class="muted">机审关着，拨到「只给建议」或「自动处理」后才会重审。</small></template>
              </span>
              <button class="btn" data-act="rerun" :disabled="!s.relayHeld || busy(key)" @click="rerun">重新机审</button>
            </div>
            <p v-else-if="key === 'amend'" class="muted" style="margin:12px 0 0;font-size:12.5px">标题、话题和说明走文字审核。单图作品换图，或局部换图、加图、改词、改模型，还要经过看图审核，两项都设为自动处理才会自动通过。其余整组换图始终由人工复核。</p>
          </template>
          <p v-else class="muted" role="status" style="margin:0">正在读取…</p>
        </div>
      </section>
      <section class="card"><div class="card-head"><h2>维护</h2><span class="grow"></span>
        <span v-if="busy('rebuild')" class="chip dot" role="status">正在重建…</span>
        <span v-else-if="s.rebuildError" class="chip amber dot" role="alert">同步状态读取失败</span>
        <span v-else-if="s.rebuild?.tracked" class="chip dot" :class="s.rebuild.pending ? 'amber' : 'green'" role="status">
          {{ s.rebuild.pending ? (s.rebuild.changed ? s.rebuild.changed + ' 篇待同步' : '待同步') : '已同步' }}
        </span>
      </div>
        <div class="card-body" style="display:flex;align-items:center;gap:12px">
          <span style="flex:1">
            <template v-if="s.rebuildError">暂时无法核对公开列表，请刷新后再试。</template>
            <template v-else-if="s.rebuild?.pending">重建公开列表会按最新稿件更新，无需重新审核。</template>
            <template v-else-if="s.rebuild?.tracked">上次同步于 {{ when(s.rebuild.publishedAt) }}</template>
            <template v-else-if="s.rebuild">尚未启用同步跟踪，可手动重建公开列表。</template>
            <template v-else>正在核对公开列表…</template>
          </span>
          <button class="btn" data-act="rebuild" :disabled="busy('rebuild')" @click="rebuild">重建公开列表</button>
        </div>
      </section>
    </div>
    <div class="stack">
      <section class="card">
        <div class="card-head"><h2>操作记录</h2></div>
        <div class="card-body">
          <p v-if="s.opsError" role="alert">操作记录没有读出来：{{ s.opsError }}</p>
          <table v-else-if="s.ops?.length" class="tbl"><tbody>
            <tr v-for="(op, i) in s.ops" :key="op.id || i"><td class="muted" style="white-space:nowrap">{{ when(op.at) }}</td><td>{{ op.summary }}</td></tr>
          </tbody></table>
          <div v-else-if="s.ops" class="empty" style="padding:20px">还没有操作记录。</div>
          <p v-else class="muted" role="status">正在读取…</p>
        </div>
      </section>
    </div>
  </div>
</template>
