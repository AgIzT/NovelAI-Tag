<script setup>
import { panelLanguage } from '../panel-language.js';

const { uiText, uiMsg } = panelLanguage('backup');
const props = defineProps({ preview: Object, mode: String, damaged: Boolean });
const rows = [
  { key: 'atlas', label: uiText('收藏'), unit: uiText('条') },
  { key: 'folders', label: uiText('收藏夹'), unit: uiText('个') },
];
function details({ key, unit }) {
  const stats = props.preview.stats[key];
  const parts = [
    uiMsg('备份 {0} {1}', stats.incoming, unit),
    props.damaged ? uiText('当前无法读取') : uiMsg('当前 {0} {1}', stats.current, unit),
    uiMsg('新增 {0} {1}', stats.added, unit),
    uiMsg('已存在 {0} {1}', stats.duplicate, unit),
  ];
  if (props.mode === 'replace' && !props.damaged) parts.push(uiMsg('将移除 {0} {1}', stats.removed, unit));
  return parts.join(' · ');
}
</script>

<template>
  <div class="favorites-backup-file">
    <b :title="preview.name">{{ preview.name }}</b>
    <span>{{ uiText('导出时间：') }}{{ preview.date }}</span>
  </div>
  <div class="favorites-backup-stats">
    <section v-for="row in rows" :key="row.key" class="favorites-backup-stat">
      <b>{{ row.label }}</b>
      <span>{{ details(row) }}</span>
    </section>
  </div>
  <p v-if="preview.stats.unknownCodexCount" class="favorites-backup-warning">
    {{ preview.stats.unknownCodexCount }} {{ uiText('条收藏来自当前未识别的法典，将原样保留。') }}
  </p>
</template>
