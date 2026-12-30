<script setup>
import { computed, watch } from 'vue';
import { D,S } from '../state.js';
import Modal from '../shared/Modal.vue';
import { modules, purposes, roles, effortNames, changes, usage, channel, eligible, canUse, provider, priceInfo, model, confirm,open } from './models.js';

const s=computed(()=>D.modelManager);
const d=computed(()=>s.value.dialog);
const m=computed(()=>d.value.form);
const titles={price:'翻译单价（选填）',edit:'模型设置',retire:'检查关联用途',enable:'启用模型',apply:'检查并应用配置',
  discard:'撤销模型草稿',restore:'恢复历史配置',calibrate:'确认校准',cancel:'撤销待确认版本',retry:'核对原请求'};
const labels={price:'保存到草稿',edit:'保存草稿',retire:'确认移出',enable:'确认启用',apply:'确认应用',discard:'撤销草稿',
  restore:'替换草稿',calibrate:'我已验证并批准',cancel:'确认撤销',retry:'沿用原编号重试'};
const channels=computed(()=>s.value.data.channels.filter(c=>!d.value.key || canUse(c,d.value.key)));
const replacements=k=>s.value.draft.models.filter(x=>x.id!==m.value.id && eligible(x,k));
const rateChannel=computed(()=>provider(channel(m.value?.channel),d.value.key || 'sentence'));
const price=computed(()=>m.value && priceInfo(m.value));
watch([()=>m.value?.channel,()=>m.value?.code],()=>{
  if(!['edit','price'].includes(d.value?.kind))return;
  d.value.amounts=price.value?.rates?.map(String)||['',''];
  d.value.error='';
},{immediate:true});
function retire(drop){open('retire',{form:model(m.value.id),drop,replace:{}});}
function close(){if(!s.value.busy)s.value.dialog=null;}
function useSeed(){Object.assign(m.value,channel(m.value.channel).seed);}
</script>

<template>
  <Modal id="modelDialog" class="mm-dialog" :title="titles[d.kind]" :busy="s.busy" @close="close">
    <div class="dlg-body stack">
      <template v-if="d.kind==='edit'">
        <label class="field">渠道
          <select class="select" v-model="m.channel" @change="useSeed">
            <option v-for="c in channels" :value="c.id" :key="c.id">{{ c.name }} · {{ c.translation?'审核和翻译':roles[c.role] }}</option>
          </select>
        </label>
        <label class="field">上游模型 ID
          <input class="input" v-model="m.code" maxlength="80" list="aiNames" autocomplete="off" spellcheck="false" />
          <datalist id="aiNames"><option v-for="name in [...new Set([...(channel(m.channel)?.models||[]),...(rateChannel?.models||[])])]" :key="name" :value="name"/></datalist>
          <small>可选已登记的型号，也可直接填写模型 ID。请勿粘贴地址或密钥。</small>
        </label>
        <label class="field">显示名称<input class="input" v-model="m.label" maxlength="40" autofocus autocomplete="off" placeholder="例如 文字审核备用"/></label>
        <label class="field">思考强度<select class="select" v-model="m.effort"><option v-for="(name,k) in effortNames" :key="k" :value="k">{{ name }}</option></select></label>
        <label class="check" v-if="d.key"><input type="checkbox" v-model="d.join"/>加入「{{ modules[d.key][0] }}」的末尾</label>
        <small v-if="d.existing && usage(m.id).length">这次编辑会影响 {{ usage(m.id).map(k=>modules[k][0]).join('、') }}。仅想调整一项时可新增模型。</small>
      </template>
      <template v-else-if="d.kind==='price'"><div><strong>{{ m.label }}</strong><small>{{ price?.name && price.name!==m.label?price.name+' · ':'' }}{{ m.code }}</small></div></template>
      <template v-else-if="d.kind==='retire'">
        <div>将{{ d.drop?'删除':'停用' }}「{{ m.label }}」。既有审核记录和译文保留。</div>
        <div v-for="k of usage(m.id)" :key="k">
          <label v-if="s.draft.order[k].length===1" class="field">{{ modules[k][0] }} · 请指定替代模型
            <select v-if="replacements(k).length" class="select" v-model="d.replace[k]"><option v-for="x of replacements(k)" :key="x.id" :value="x.id">{{ x.label }}</option></select>
            <small v-else>暂时没有合适的替代，请先添加。</small>
          </label>
          <span v-else>{{ modules[k][0] }} · 其余模型按原次序前移</span>
        </div>
      </template>
      <template v-else-if="d.kind==='apply'">
        <div class="note plain">请核对以下变更。服务确认前会继续使用原设置。</div>
        <div v-if="d.takeover?.length">确认启用下列{{ roles[d.takeover[0]] }}配置。每个用途按自己的顺序调用。</div>
        <div v-for="line in changes(s)" :key="line">{{ line }}</div>
        <div v-for="(info,k) in modules" :key="k"><b>{{ info[0] }}</b>
          <small>{{ s.draft.order[k].map(id=>model(id).label).join(' → ') || '未配置' }}</small>
        </div>
      </template>
      <template v-else-if="d.kind==='calibrate'">
        <div>{{ d.item.spec.label }} · {{ purposes[d.item.purpose] }} · {{ d.item.spec.code }}</div>
        <div class="note amber">此操作仅记录人工确认，不运行校准。请先按机审维护流程核对固定样本和对应分区的规则。其他用途仍须分别确认。</div>
      </template>
      <template v-else-if="d.kind==='enable'">启用「{{ m.label }}」后，还需要加入对应的调用顺序。</template>
      <template v-else-if="d.kind==='cancel'">取消服务器尚未确认的配置，不改变当前生效版本。</template>
      <template v-else-if="d.kind==='discard'">放弃这次所有未应用的变更，重新载入当前配置。</template>
      <template v-else-if="d.kind==='restore'">用 v{{ d.version.version }} 恢复模型和顺序，保留当前可用的单价。核对后保存。</template>
      <template v-else>将使用同一操作编号核对结果。若上次请求未送达，将继续提交。</template>
      <component v-if="['edit','price'].includes(d.kind) && price?.editable" :is="d.kind==='edit'?'details':'div'" class="mm-rate-form">
        <summary v-if="d.kind==='edit'">翻译单价（选填）</summary>
        <p>每百万 token 的美元价格。输出包含思考费用。</p>
        <div class="mm-rates">
          <label class="field">输入单价（美元）<input class="input" inputmode="decimal" autocomplete="off" placeholder="选填" v-model.trim="d.amounts[0]"/></label>
          <label class="field">输出单价（美元）<input class="input" inputmode="decimal" autocomplete="off" placeholder="选填" v-model.trim="d.amounts[1]"/></label>
        </div>
        <small v-if="price.base">留空恢复渠道默认价，输入 ${{ price.base[0] }}，输出 ${{ price.base[1] }}。</small>
        <small v-else>留空也能翻译，只统计 token，不计入美元预算。服务商仍可能收费。</small>
        <button v-if="price.custom" type="button" class="btn sm ghost" @click="d.amounts=['','']">{{ price.base?'恢复渠道默认价':'清除单价' }}</button>
      </component>
      <div v-if="d.kind==='edit' && d.existing" class="mm-actions">
        <button class="btn sm ghost" :disabled="s.busy" @click="m.enabled?retire(false):open('enable',{form:m})">{{ m.enabled?'停用模型':'启用模型' }}</button>
        <button class="btn sm ghost mm-danger" :disabled="s.busy" @click="retire(true)">删除模型</button>
      </div>
      <div v-if="d.error" role="alert" class="note amber">{{ d.error }}</div>
    </div>
    <template #footer>
      <button class="btn" :disabled="s.busy" @click="close">取消</button>
      <button class="btn" :class="['retire','discard','cancel'].includes(d.kind)?'danger':'primary'"
              :disabled="s.busy || (d.kind==='apply' && s.stale)" @click="confirm">{{ s.busy?'正在提交…':!S.modelDirty && ['price','edit'].includes(d.kind)?'保存':labels[d.kind] }}</button>
    </template>
  </Modal>
</template>
