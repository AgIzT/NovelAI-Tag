<script setup>
import { computed } from 'vue';
import Modal from '../shared/Modal.vue';
import { D } from '../state.js';
import { modes, slotName, usd, confirm, retryLabel } from './translations.js';
const s=computed(()=>D.zh);
const d=computed(()=>s.value.dialog);
const titles={settings:'翻译设置',estimate:'查找缺项',start:'补译缺项',pause:'暂停历史批次',resume:'继续历史批次',
  finish:'终止历史批次',correct:'人工校对',release:'发布试译',retry:'安排翻译'};
const submit={settings:'保存设置',estimate:'只估量',start:'确认启动',pause:'暂停',resume:'继续',finish:'确认终止',
  correct:'发布校对',release:'发布本栏',retry:'确认安排'};
const all=computed(()=>d.value.target?.scope==='all');
const usesModel=computed(()=>s.value.data.settings.external && (
  (d.value.zone || s.value.item?.zone)!=='nsfw' || s.value.data.settings.nsfwExternal
));
const close=()=>{if(!s.value.busy||d.value.kind==='estimate')s.value.dialog=null;};
</script>

<template>
  <Modal id="translationDialog" class="mm-dialog" :title="all?'一键补缺':d.kind==='retry'?retryLabel(d.field):titles[d.kind]" :busy="s.busy" @close="close">
    <div class="dlg-body stack">
      <div v-if="s.data.demo" class="note plain">本机演示 · 使用合成译文，不产生费用。</div>
      <div v-if="d.error" role="alert" class="note amber">{{ d.error }}</div>
      <template v-if="d.request"><small>本次重试保留提交时的范围与版本。</small></template>
      <template v-else-if="d.kind==='settings'">
        <label class="field">新稿处理
          <select class="select" v-model="d.form.mode" @change="d.form.mode==='auto' && (d.form.show=true)">
            <option v-for="(label,k) in modes" :key="k" :value="k">{{ k==='auto' && !d.form.show ? '自动翻译，暂不展示' : label }}</option>
          </select>
        </label>
        <label class="field">翻译范围
          <select class="select" v-model="d.range">
            <option value="all">全部区域（含 NSFW）</option>
            <option value="safe">仅常规区</option>
            <option value="local">只查词库</option>
          </select>
        </label>
        <label v-if="d.range!=='local'" class="field">每日上限（美元）
          <input class="input" type="number" min="0.01" max="100" step="0.01" v-model.number="d.amount"/>
          <small>只计算已定价模型，未填价的中转只统计 token。</small>
        </label>
        <div class="mm-row">
          <span>{{ d.form.show?'已发布译文正常展示':'已发布译文全部隐藏' }}</span>
          <button class="btn sm" @click="d.form.show=!d.form.show">{{ d.form.show?'隐藏译文':'恢复展示' }}</button>
        </div>
      </template>
      <template v-else-if="d.kind==='estimate'">
        <b>正在查找缺项{{ all?' · 已检查 '+d.checked+' 篇':'' }}</b>
        <small>只核对已公开的原文和译文，不请求模型。</small>
      </template>
      <template v-else-if="d.kind==='start'">
        <template v-if="all">
          <b>检查 {{ d.checked }} 篇，{{ d.estimate.size }} 篇有缺项</b>
          <small v-if="d.estimate.size">常规区 {{ d.estimate.safe }} 篇 · NSFW 区 {{ d.estimate.nsfw }} 篇。</small>
          <details v-if="d.items.length" class="zt-gaps">
            <summary>查看缺项清单（{{ d.estimate.units }} 处，去重后 {{ d.items.length }} 项）</summary>
            <ol><li v-for="[text,n] in d.items.slice(0,d.take)" :key="text">{{ text }} <small v-if="n>1">× {{ n }}</small></li></ol>
            <button v-if="d.items.length>d.take" class="btn sm" @click="d.take+=100">展开更多</button>
          </details>
        </template>
        <div v-else>{{ d.title }} · {{ d.target.scope==='image'?'当前图片':'整篇' }} · {{ d.estimate.fields }} 栏，共 {{ d.estimate.units }} 处缺项</div>
        <template v-if="d.estimate.size">
          <small v-if="usesModel">先查词库和缓存，只把仍缺的内容交给模型。</small>
          <label class="field">本批译文
            <select class="select" v-model="d.mode"><option value="preview">仅后台试译</option><option v-if="s.data.settings.show" value="auto">自动展示</option></select>
          </label>
          <label class="field" v-if="usesModel">本批上限（美元）<input class="input" v-model.number="d.amount" type="number" min="0.01" max="100" step="0.01"/></label>
          <small v-if="usesModel">未定价的中转只统计 token。此前未发布的试译保留在后台。</small>
          <small v-else>只查词库，不调用模型。</small>
        </template>
        <p v-else>没有需要补译的内容。</p>
      </template>
      <template v-else-if="d.kind==='correct'">
        <div class="note plain">第 {{ d.ref.image+1 }} 张 · {{ slotName(d.ref.slot) }}。{{ d.field.locked ? '此栏已整栏锁定，发布校对后仍保持锁定。' : '只锁定你改过的位置。清空已有译文会保留原文，原本空白的仍可补译。' }}</div>
        <label class="field" v-for="line in d.lines" :key="line.i">
          <span class="mono">{{ line.raw }}</span>
          <textarea class="textarea" v-model="line.zh" :rows="line.raw.length>60?3:1" :aria-label="'第 '+(line.i+1)+' 段中文'"></textarea>
        </label>
      </template>
      <p v-else-if="d.kind==='release'">确认发布这张图「{{ slotName(d.ref.slot) }}」的试译？{{ s.data.settings.show?'发布后即可查看。':'译文已全站隐藏，恢复展示后才可查看。' }}</p>
      <template v-else-if="d.kind==='retry'">
        <p>{{ retryLabel(d.field)==='补译剩余项'?'只补还没有译文的位置。':'保留人工修改和排除项。' }}{{ !d.field.preview && s.data.settings.mode==='auto'?(s.data.settings.show?'完成后自动展示。':'译文仍保持隐藏。'):'完成后仅在后台试译。' }}</p>
        <div class="note plain">{{ usesModel?'先查词库，缺项再用模型。只有已定价的调用计入每日预算。':'当前分区只使用词库，不向外部模型发送。' }}</div>
        <label v-if="d.field.state==='unknown'" class="check"><input v-model="d.reconciled" type="checkbox"/>已向供应商核对上次请求，确认可以再次计费</label>
      </template>
      <p v-else-if="d.kind==='pause'">暂停新任务，已发出的请求仍计费并允许回传结果。</p>
      <template v-else-if="d.kind==='resume'">
        <p>原上限 {{ usd(d.batch.cap) }}，已使用或预留 {{ usd(d.batch.spend) }}。可按原金额继续，或提高本批上限。每日上限仍然有效。</p>
        <label class="field">本批预算上限（美元）<input class="input" type="number" :min="d.batch.cap/1e6" max="100" step="0.01" v-model.number="d.amount"/></label>
        <div class="note amber" v-if="d.amount>d.batch.cap/1e6">确认继续将授权增加 {{ usd(Math.round(d.amount*1e6)-d.batch.cap) }} 的批次预算。</div>
      </template>
      <p v-else>终止未完成的历史任务。已发布的译文和已发生的用量将保留。</p>
    </div>
    <template #footer>
      <button class="btn" @click="close" :disabled="s.busy && d.kind!=='estimate'">取消</button>
      <button class="btn" :class="d.kind==='finish'?'danger':'primary'" @click="confirm"
              :disabled="s.busy || d.kind==='start' && !d.estimate.size">{{ d.request?'核对并重试':s.busy?(d.kind==='estimate'?'扫描中…':'正在保存…'):d.kind==='start'?'开始补译':d.kind==='estimate'?'重新扫描':submit[d.kind] }}</button>
    </template>
  </Modal>
</template>
