<script setup>
import { useAccount } from './context.js';
const props = defineProps({ back: Function });
const host = useAccount();
const leave = props.back || host.close;
host.setEscape(leave);
</script>

<template>
  <header class="acct-modal-head">
    <div><h2 id="accountPrivacyTitle">账号与隐私说明</h2><p>关于邮箱验证与云端数据的存储范围。</p></div>
    <button class="acct-modal-close ui-press" type="button" aria-label="关闭" data-leave @click="leave">×</button>
  </header>
  <div class="acct-modal-body">
    <section class="acct-section">
      <div class="acct-section-head"><h3>云端存储内容</h3></div>
      <ul class="privacy-list">
        <li>邮箱的加密摘要与打码显示（如 <code>ab***@qq.com</code>）。</li>
        <li>自定义名称、头像与创作者主页（非匿名共创投稿公开展示）。</li>
        <li>收藏条目键、收藏夹、归属关系、备注，以及近 7 天压缩快照。</li>
        <li>社区绘集提交或手动认领的投稿关联关系，以及登录会话摘要。</li>
      </ul>
    </section>
    <section class="acct-section">
      <div class="acct-section-head"><h3>不存储内容</h3></div>
      <ul class="privacy-list">
        <li>明文邮箱、密码。</li>
        <li>浏览记录、搜索记录、屏蔽词、Tag 中转站与设置。</li>
      </ul>
    </section>
    <section class="acct-section">
      <div class="acct-section-head"><h3>边界说明</h3></div>
      <ul class="privacy-list">
        <li>发信服务日志会短暂记录收件地址。</li>
        <li>云端收藏未做端到端加密；如需完全离线保管，请勿登录同步并改用本地 JSON 导出。</li>
        <li>由于不存明文邮箱，原邮箱丢失时站方无法核实身份，不提供人工找回。</li>
      </ul>
    </section>
  </div>
  <footer class="acct-modal-foot"><button class="panel-action is-primary is-sm" type="button" data-leave @click="leave">知道了</button></footer>
</template>
