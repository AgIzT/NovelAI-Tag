<script setup>
import { ref } from 'vue';

const help = ref(null);
defineExpose({ open: () => help.value.showModal() });
</script>

<template>
  <dialog ref="help">
    <div class="dlg-head"><h2>快捷键</h2><button class="btn sm ghost" @click="help.close()">关闭</button></div><div class="dlg-body"><div class="keys">
        <kbd>/</kbd><span>搜索</span><kbd>J</kbd><span>下一篇 / 下一条</span><kbd>K</kbd><span>上一篇 / 上一条</span>
        <kbd>A</kbd><span>通过（逐篇审核）</span><kbd>F</kbd><span>逐篇审核时通过并精选，精选预览时切换星标</span><kbd>N</kbd><span>标为 NSFW / 取消</span><kbd>R</kbd><span>退回</span>
        <kbd>←</kbd><span>同一篇的上一张图</span><kbd>→</kbd><span>同一篇的下一张图</span><kbd>Ctrl A</kbd><span>全选（投稿列表）</span>
        <kbd>Esc</kbd><span>关闭详情或对话框</span><kbd>?</kbd><span>显示这张表</span></div></div>
  </dialog>
</template>
