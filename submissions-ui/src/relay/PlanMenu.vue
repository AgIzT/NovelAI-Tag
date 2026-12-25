<script setup>
defineProps({ commands: Object, disabled: Number, hasContent: Boolean, channelLabel: String });
</script>

<template>
  <button id="relayNewPlan" class="ui-press" type="button" role="menuitem" @click="commands.create">新建方案</button>
  <button id="relayDuplicatePlan" class="ui-press" type="button" role="menuitem" @click="commands.duplicate">复制为副本</button>
  <button id="relayRenamePlan" class="ui-press" type="button" role="menuitem" @click="commands.rename">重命名</button>
  <button id="relayDeletePlan" class="ui-press" type="button" role="menuitem" @click="commands.remove">删除方案</button>
  <button id="relayMenuEnableAll" class="ui-press relay-plan-menu-mobile" type="button" role="menuitem"
    :hidden="!disabled" @click="commands.enable">{{ disabled ? '全部启用（' + disabled + '）' : '全部启用' }}</button>
  <button id="relayMenuClearChannel" class="ui-press relay-plan-menu-mobile is-danger" type="button" role="menuitem"
    :hidden="!hasContent" @click="commands.clear">清空当前{{ channelLabel }}</button>
  <!-- 文件选择和下载需要原始点击的用户激活，交给原生备份入口。 -->
  <button id="relayExportBackup" class="ui-press" type="button" role="menuitem">导出方案备份</button>
  <button id="relayImportBackup" class="ui-press" type="button" role="menuitem">恢复方案备份</button>
</template>
