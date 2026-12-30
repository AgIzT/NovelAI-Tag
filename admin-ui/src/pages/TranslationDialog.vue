<script setup>
import { computed } from 'vue';
import Modal from '../shared/Modal.vue';
import { D } from '../state.js';
import { modes, slotName, usd, confirm } from './translations.js';
const s=computed(()=>D.zh);
const d=computed(()=>s.value.dialog);
const titles={settings:'翻译设置',estimate:'估量历史补译',start:'确认历史补译',pause:'暂停历史批次',resume:'继续历史批次',
  finish:'终止历史批次',correct:'人工校对',release:'发布试译',retry:'安排翻译'};
const submit={settings:'保存设置',estimate:'只估量',start:'确认启动',pause:'暂停',resume:'继续',finish:'确认终止',
  correct:'发布并锁定',release:'发布本栏',retry:'确认安排'};
const close=()=>{if(!s.value.busy)s.value.dialog=null;};
</script>

<template>
  <Modal id="translationDialog" class="mm-dialog" :title="d.target?(d.kind==='estimate'?'估量补译缺项':'确认补译缺项'):titles[d.kind]" :busy="s.busy" @close="close">
    <div class="dlg-body stack">
      <div v-if="s.data.demo" class="note plain">本机演示 · 使用合成译文，不产生费用。</div>
      <div v-if="d.error" role="alert" class="note amber">{{ d.error }}</div>
      <template v-if="d.request"><small>本次重试保留提交时的范围与版本。</small></template>
      <template v-else-if="d.kind==='settings'">
        <label class="field">新稿翻译
          <select class="select" v-model="d.form.mode">
            <option v-for="(label,k) in modes" :key="k" :value="k">{{ label }}</option>
          </select>
          <small>试译只在后台可见。关闭新稿翻译后，历史批次仍需单独暂停。</small>
        </label>
        <label class="check"><input type="checkbox" v-model="d.form.show"/>访客可以看到已发布的绘集译文</label>
        <label class="check"><input type="checkbox" v-model="d.form.external"/>允许把常规区的公开提示词交给选定的翻译服务商</label>
        <template v-if="d.form.external">
          <label class="check"><input type="checkbox" v-model="d.form.nsfwExternal"/>另允许 NSFW 区的公开文字外发</label>
          <label class="field">已定价模型每日上限（美元，UTC）
            <input class="input" type="number" min="0.01" max="100" step="0.01" v-model.number="d.amount"/>
          </label>
          <div class="note amber">更改外发权限会影响所有未完成任务。已发出的请求无法撤销。仅在服务商允许的用途、地区和受众范围内启用。</div>
          <small>未填单价的中转只统计 token，不受美元上限限制，服务商仍可能收费。</small>
          <label class="check"><input type="checkbox" v-model="d.permitted"/>已核对投稿授权、服务商要求、可外发范围与费用</label>
        </template>
        <small v-else>只使用词典和已有译名，不调用付费模型。</small>
      </template>
      <template v-else-if="d.kind==='estimate' && d.target">
        <b>{{ d.title }} · {{ d.target.scope==='image'?'第 '+(d.target.image+1)+' 张':'整篇' }}</b>
        <p>只安排尚无任务、失败和部分完成的栏位。跳过人工锁定、内容拦截、待核账和已有完整译文的栏位。相同原文在同一栏位只算一次。</p>
        <small>本步只计算范围，不请求模型。</small>
      </template>
      <template v-else-if="d.kind==='estimate'">
        <label class="field">作品分区<select class="select" v-model="d.zone"><option value="safe">常规区</option><option value="nsfw">NSFW 区</option></select></label>
        <label class="field">从最近公开的作品开始
          <select class="select" v-model.number="d.limit"><option v-for="n in [20,50,100,500,1000]" :key="n" :value="n">最多 {{ n }} 篇</option></select>
        </label>
        <small>估量不会调用模型。包括尚未安排的作品和上次终止的任务。开启外发后，也会补上之前只查词库的缺项。整批和每日额度分别检查，先达到哪一项就先暂停。</small>
      </template>
      <template v-else-if="d.kind==='start'">
        <b>{{ d.zone==='safe'?'常规区':'NSFW 区' }} · {{ d.estimate.size }} 篇 · {{ d.estimate.images }} 张图</b>
        <div v-if="d.target">{{ d.title }} · {{ d.target.scope==='image'?'当前图片':'整篇' }} · {{ d.estimate.fields }} 个栏位</div>
        <template v-if="d.estimate.size">
          <small>清单按当前版本核对，开跑前再次确认。改稿和撤回会跳过。</small>
          <label class="field">本批译文
            <select class="select" v-model="d.mode"><option value="preview">仅后台试译</option><option value="auto">自动展示</option></select>
          </label>
          <label class="field">本批预算上限（美元）<input class="input" v-model.number="d.amount" type="number" min="0.01" max="100" step="0.01"/></label>
          <div class="note plain" v-if="s.data.settings.external && (d.zone==='safe'||s.data.settings.nsfwExternal)">
            预算只限制已定价的模型，每日上限 {{ usd(s.data.settings.dailyCap) }}。未填单价的中转只统计 token，服务商仍可能收费。
          </div>
          <div v-else class="note plain">当前分区只匹配词库，不外发。</div>
          <label v-if="d.mode==='auto'" class="check"><input type="checkbox" v-model="d.releaseConfirmed"/>确认将校验成功的译文展示给访客</label>
        </template>
        <p v-else>当前范围没有可补译的缺项。</p>
      </template>
      <template v-else-if="d.kind==='correct'">
        <div class="note plain">第 {{ d.ref.image+1 }} 张 · {{ slotName(d.ref.slot) }}。保存会发布并锁定本栏，留空的条目不显示这次译文。</div>
        <label class="field" v-for="line in d.lines" :key="line.i">
          <span class="mono">{{ line.raw }}</span>
          <textarea class="textarea" v-model="line.zh" :rows="line.raw.length>60?3:1" :aria-label="'第 '+(line.i+1)+' 段中文'"></textarea>
        </label>
      </template>
      <p v-else-if="d.kind==='release'">确认将这张图「{{ slotName(d.ref.slot) }}」的试译显示给访客？原文或译文已变更时会停止发布。</p>
      <template v-else-if="d.kind==='retry'">
        <p>只处理当前栏。{{ s.data.settings.mode==='auto'?'新译文会自动展示。':'完成后仅在后台试译，复核后再发布。' }}已有公开译文保留至新版本就绪。</p>
        <div class="note plain">{{ s.data.settings.external && (s.item.zone==='safe'||s.data.settings.nsfwExternal)?'会请求翻译模型。只有已定价的调用计入每日预算。':'当前分区只使用词库，不向外部模型发送。' }}</div>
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
      <button class="btn" @click="close" :disabled="s.busy">取消</button>
      <button class="btn" :class="d.kind==='finish'?'danger':'primary'" @click="confirm"
              :disabled="s.busy || d.kind==='start' && !d.estimate.size">{{ d.request?'核对并重试':s.busy?'正在提交…':submit[d.kind] }}</button>
    </template>
  </Modal>
</template>
