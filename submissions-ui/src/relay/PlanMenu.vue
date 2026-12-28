<script setup>
import { panelLanguage } from '../panel-language.js';

const { uiText } = panelLanguage('relay');
defineProps({ commands: Object, disabled: Number, hasContent: Boolean, channelLabel: String });
</script>

<template>
  <button id="relayNewPlan" class="ui-press" type="button" role="menuitem" @click="commands.create">{{ uiText('新建方案') }}</button>
  <button id="relayDuplicatePlan" class="ui-press" type="button" role="menuitem" @click="commands.duplicate">{{ uiText('复制为副本') }}</button>
  <button id="relayRenamePlan" class="ui-press" type="button" role="menuitem" @click="commands.rename">{{ uiText('重命名') }}</button>
  <button id="relayDeletePlan" class="ui-press" type="button" role="menuitem" @click="commands.remove">{{ uiText('删除方案') }}</button>
  <button id="relayMenuEnableAll" class="ui-press relay-plan-menu-mobile" type="button" role="menuitem"
    :hidden="!disabled" @click="commands.enable">{{ disabled ? uiText('全部启用（') + disabled + '）' : uiText('全部启用') }}</button>
  <button id="relayMenuClearChannel" class="ui-press relay-plan-menu-mobile is-danger" type="button" role="menuitem"
    :hidden="!hasContent" @click="commands.clear">{{ uiText('清空当前') }}{{ channelLabel }}</button>
  <!-- 文件选择和下载需要原始点击的用户激活，交给原生备份入口。 -->
  <button id="relayExportBackup" class="ui-press" type="button" role="menuitem">{{ uiText('导出方案备份') }}</button>
  <button id="relayImportBackup" class="ui-press" type="button" role="menuitem">{{ uiText('恢复方案备份') }}</button>
</template>
