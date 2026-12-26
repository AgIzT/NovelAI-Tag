<script setup>
const props = defineProps({ preview: Object, mode: String, damaged: Boolean });
const rows = [
  { key: 'atlas', label: '收藏', unit: '条' },
  { key: 'folders', label: '收藏夹', unit: '个' },
];
function details({ key, unit }) {
  const stats = props.preview.stats[key];
  const parts = [
    `备份 ${stats.incoming} ${unit}`,
    props.damaged ? '当前无法读取' : `当前 ${stats.current} ${unit}`,
    `新增 ${stats.added} ${unit}`,
    `已存在 ${stats.duplicate} ${unit}`,
  ];
  if (props.mode === 'replace' && !props.damaged) parts.push(`将移除 ${stats.removed} ${unit}`);
  return parts.join(' · ');
}
</script>

<template>
  <div class="favorites-backup-file">
    <b :title="preview.name">{{ preview.name }}</b>
    <span>导出时间：{{ preview.date }}</span>
  </div>
  <div class="favorites-backup-stats">
    <section v-for="row in rows" :key="row.key" class="favorites-backup-stat">
      <b>{{ row.label }}</b>
      <span>{{ details(row) }}</span>
    </section>
  </div>
  <p v-if="preview.stats.unknownCodexCount" class="favorites-backup-warning">
    {{ preview.stats.unknownCodexCount }} 条收藏来自当前未识别的法典，将原样保留。
  </p>
</template>
