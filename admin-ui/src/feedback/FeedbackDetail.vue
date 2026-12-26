<script setup>
import { computed } from 'vue';

const props = defineProps({ item: Object, progress: Object, directory: String, link: String, saving: Boolean });
const emit = defineEmits(['save', 'copy', 'remove']);
const reply = defineModel('reply', { type: String, required: true });
const visible = defineModel('visible', { type: Boolean, required: true });
const stage = defineModel('stage', { type: String, required: true });
const ctx = computed(() => props.item.context || {});
</script>

<template>
  <section class="card">
    <div class="card-head">
      <h2>{{ item.label }}</h2><span class="grow"></span>
      <span class="muted" style="font-size:13px">{{ item.time }}</span>
    </div>
    <div class="card-body">
      <p style="margin:0 0 14px;font-size:15px;white-space:pre-wrap">{{ item.description }}</p>
      <dl class="ctx">
        <template v-if="ctx.codex?.title || ctx.codex?.id">
          <dt>法典</dt><dd>{{ ctx.codex.title || ctx.codex.id }}</dd>
        </template>
        <template v-if="ctx.entry?.title || ctx.entry?.id">
          <dt>词条</dt>
          <dd>
            <a v-if="link" :href="link" target="_blank" rel="noopener">{{ ctx.entry.title || ctx.entry.id }} ↗</a>
            <template v-else>{{ ctx.entry.title || ctx.entry.id }}</template>
          </dd>
        </template>
        <template v-if="directory"><dt>目录</dt><dd>{{ directory }}</dd></template>
        <template v-if="ctx.page?.url"><dt>页面地址</dt><dd>{{ ctx.page.url }}</dd></template>
        <dt>联系方式</dt><dd><template v-if="item.contact">{{ item.contact }}</template><span v-else class="muted">未留</span></dd>
      </dl>
      <div class="block">
        <h3>展示进度</h3>
        <div class="progress">
          <template v-for="(value, key) in progress" :key="key">
            <span v-if="key === 'completed'" class="sep"></span>
            <button :data-progress="key" :class="{ on: stage === key }" :aria-pressed="stage === key"
                    @click="stage = key">{{ value[0] }}</button>
          </template>
        </div>
        <p class="progress-desc">{{ progress[stage][1] }}</p>
      </div>
      <div class="block">
        <h3>回复</h3>
        <textarea id="fbReply" v-model="reply" class="textarea" maxlength="2000" placeholder="反馈人能在反馈进度里看到"></textarea>
        <label class="check" style="margin-top:8px"><input id="fbPublic" v-model="visible" type="checkbox">公开到反馈进度</label>
      </div>
    </div>
    <div class="actionbar">
      <button class="btn" @click="emit('copy')">复制</button>
      <button class="btn danger" @click="emit('remove')">永久删除</button>
      <span class="grow"></span>
      <button class="btn primary" :disabled="saving" @click="emit('save')">保存</button>
    </div>
  </section>
</template>
