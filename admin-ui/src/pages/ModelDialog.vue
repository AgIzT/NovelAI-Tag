<script setup>
import { computed } from 'vue';
import { D } from '../state.js';
import Modal from '../shared/Modal.vue';
import { modules, purposes, roles, effortNames, changes, usage, channel, eligible, canUse, provider, confirm } from './models.js';

const s=computed(()=>D.modelManager);
const d=computed(()=>s.value.dialog);
const m=computed(()=>d.value.form);
const titles={edit:'模型设置',retire:'检查关联用途',enable:'启用模型',apply:'检查并应用配置',
  discard:'撤销模型草稿',restore:'恢复历史配置',calibrate:'确认校准',cancel:'撤销待确认版本',retry:'核对原请求'};
const labels={edit:'保存草稿',retire:'确认移出',enable:'确认启用',apply:'确认应用',discard:'撤销草稿',
  restore:'替换草稿',calibrate:'我已验证并批准',cancel:'确认撤销',retry:'沿用原编号重试'};
const channels=computed(()=>s.value.data.channels.filter(c=>!d.value.key || canUse(c,d.value.key)));
const replacements=k=>s.value.draft.models.filter(x=>x.id!==m.value.id && eligible(x,k));
const rateChannel=computed(()=>provider(channel(m.value?.channel),d.value.key || 'sentence'));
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
          <small v-if="rateChannel?.priced && !rateChannel.priced.includes(m.code)" class="note amber">可先测试。保存翻译顺序前，请在本机「管理模型渠道」登记该型号的单价。</small>
        </label>
        <label class="field">显示名称<input class="input" v-model="m.label" maxlength="40" autofocus autocomplete="off" placeholder="例如 文字审核备用"/></label>
        <label class="field">思考强度<select class="select" v-model="m.effort"><option v-for="(name,k) in effortNames" :key="k" :value="k">{{ name }}</option></select></label>
        <label class="check" v-if="d.key"><input type="checkbox" v-model="d.join"/>加入「{{ modules[d.key][0] }}」的末尾</label>
        <small v-if="d.existing && usage(m.id).length">这次编辑会影响 {{ usage(m.id).map(k=>modules[k][0]).join('、') }}。仅想调整一项时可新增模型。</small>
      </template>
      <template v-else-if="d.kind==='retire'">
        <div>将{{ d.drop?'删除':'停用' }}「{{ m.label }}」。只修改草稿，既有审核记录和译文保留。</div>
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
        <div v-for="(list,k) in s.draft.order" :key="k"><b>{{ modules[k][0] }}</b>
          <small>{{ list.map(id=>s.draft.models.find(x=>x.id===id)?.label).join(' → ') || '未配置' }}</small>
        </div>
      </template>
      <template v-else-if="d.kind==='calibrate'">
        <div>{{ d.item.spec.label }} · {{ purposes[d.item.purpose] }} · {{ d.item.spec.code }}</div>
        <div class="note amber">此操作仅记录人工确认，不运行校准。请先按机审维护流程核对固定样本和对应分区的规则。其他用途仍须分别确认。</div>
      </template>
      <template v-else-if="d.kind==='enable'">启用「{{ m.label }}」后，还需要加入对应的调用顺序。</template>
      <template v-else-if="d.kind==='cancel'">取消服务器尚未确认的配置，不改变当前生效版本。</template>
      <template v-else-if="d.kind==='discard'">放弃这次所有未应用的变更，重新载入当前配置。</template>
      <template v-else-if="d.kind==='restore'">用 v{{ d.version.version }} 替换当前模型草稿，重新核对后才能应用。不会恢复被撤销的凭据。</template>
      <template v-else>将使用同一操作编号核对结果。若上次请求未送达，将继续提交。</template>
      <div v-if="d.error" role="alert" class="note amber">{{ d.error }}</div>
    </div>
    <template #footer>
      <button class="btn" :disabled="s.busy" @click="close">取消</button>
      <button class="btn" :class="['retire','discard','cancel'].includes(d.kind)?'danger':'primary'"
              :disabled="s.busy || (d.kind==='apply' && s.stale)" @click="confirm">{{ s.busy?'正在提交…':labels[d.kind] }}</button>
    </template>
  </Modal>
</template>
