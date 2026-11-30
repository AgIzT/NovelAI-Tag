import { loadDialogStyles } from './compose-display.js';

export function mountSubmitDialog() {
  const ready = loadDialogStyles();
  if (document.getElementById('submitMask')) return ready;
  const template = document.createElement('template');
  template.innerHTML = `
    <div id="submitMask" class="community-mask community-action-mask" role="dialog" aria-modal="true" aria-labelledby="submitTitle" hidden>
      <form id="submitForm" class="dialog-panel submit-panel compose-panel" tabindex="-1" novalidate>
        <button class="ui-press dialog-close" type="button" data-close-submit aria-label="关闭投稿弹窗">×</button>
        <h2 id="submitTitle">投稿到共创广场</h2>
        <div class="guard-box compose-guard" id="subDraftGuard" role="alertdialog" aria-labelledby="subDraftGuardTitle" hidden>
          <b id="subDraftGuardTitle">草稿中已有尚未送审的图片</b>
          <span>改用新的投稿来源会清空当前已选图片与修改。</span>
          <div class="guard-actions">
            <button type="button" class="panel-action is-danger is-sm" data-draft-replace>清空并改用新来源</button>
            <button type="button" class="panel-action is-sm" data-draft-keep>保留当前草稿</button>
          </div>
        </div>
        <div class="compose-context" id="subContext" hidden><span></span><button type="button" aria-label="清除投稿来源">×</button></div>
        <button id="subDrop" class="sub-drop ui-press" type="button">
          <strong>拖入成品图，或点此选图</strong>
          <span>可粘贴图片 · 支持 1–6 张 PNG、JPEG 或 WebP，自动读取生成参数</span>
        </button>
        <input id="subFile" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden>
        <div id="subWork" hidden>
          <div class="compose-modes" id="subModes" hidden>
            <b id="subModeCount"></b>
            <div class="seg-tabs compose-segments" role="radiogroup" aria-label="多图投稿方式" style="--seg-count:2;--seg-index:0">
              <button type="button" role="radio" data-mode="set" aria-checked="true" aria-pressed="true">合为套图</button><button type="button" role="radio" data-mode="batch" aria-checked="false" aria-pressed="false">逐张投稿</button>
            </div>
          </div>
          <div class="compose-main">
            <div class="compose-rail">
              <div class="compose-card"><button type="button" class="compose-card-cover ui-press" id="subSetCover" hidden>设为封面</button><button type="button" class="compose-card-remove" id="subCardRemove" aria-label="移除当前图片" hidden>×</button><img id="subPreviewImage" alt="当前图片的作品卡预览"><div><b id="subPreviewTitle"></b><small id="subPreviewCredit"></small></div></div>
              <div id="subPreviews" class="sub-previews" aria-label="选择要编辑的图片"></div>
            </div>
            <div class="compose-fields">
              <div class="sub-field">
                <div class="compose-field-head"><label for="subPrompt">正向提示词</label><span id="subPromptSrc" class="compose-signal"></span></div>
                <textarea id="subPrompt" class="mono" maxlength="2000" rows="3" placeholder="填写与成品图对应的正向词"></textarea>
              </div>
              <div id="subParamChoice" class="compose-param-choice" hidden><button type="button" data-use="source">带入来源词</button><button type="button" data-use="image">恢复原图词</button></div>
              <div id="subCharacters"></div>
              <div class="sub-field">
                <div class="compose-field-head"><label>内容分类</label><small id="subCategoryHint"></small></div>
                <div id="subCategoryList" class="sub-cat-list"></div><input id="subCategory" type="hidden" value="随手分享">
              </div>
              <div class="sub-field"><label for="subTitle">作品标题</label><input type="text" id="subTitle" maxlength="60" placeholder="留空时自动命名"></div>
              <details id="subMore" class="sub-more"><summary>负面提示词</summary>
                <div class="sub-more-body"><textarea aria-label="负面提示词" id="subNegative" class="compose-negative" rows="3" maxlength="2000" placeholder="填写需要排除的内容（可选）"></textarea></div>
              </details>
              <label class="compose-check"><input type="checkbox" id="subNsfw">含成人向内容 <small id="subHint"></small></label>
            </div>
          </div>
          <div id="subBatch" class="compose-batch" hidden>
            <label class="compose-check"><input id="subBatchNsfw" type="checkbox">所有投稿均标为成人向</label>
            <div id="subBatchRows"></div>
          </div>
          <div class="compose-byline sub-row">
            <div class="sub-field"><label for="subName">投稿人名称</label><input type="text" id="subName" maxlength="20" placeholder="匿名"></div>
            <div class="sub-field"><label for="subAuthorUrl">创作者主页（可选）</label><input type="url" id="subAuthorUrl" maxlength="512" placeholder="https://"></div>
          </div>
          <p id="subProgress" class="compose-progress" aria-live="polite"></p>
          <details class="sub-more"><summary>创作说明与话题</summary><div class="sub-more-body">
            <div class="sub-field"><label for="subComment">创作说明</label><textarea id="subComment" maxlength="500"></textarea></div>
            <div class="sub-field"><label for="subTags">话题标签</label><input type="text" id="subTags" maxlength="200" placeholder="多个标签用逗号分隔"></div>
          </div></details>
          <div class="compose-permissions">
            <label class="compose-consent"><input type="checkbox" id="subConsent">我确认为本人生成或已获原作者授权，同意在本站公开展示并提供原图及参数。</label>
            <label class="compose-consent"><input type="checkbox" id="subAllowCodex">另同意署名收录到静态法典，包含原图及参数（可选）。</label>
          </div>
        </div>
        <div id="subAccount" class="compose-account-strip" hidden><span></span><button type="button" class="panel-action is-sm" data-submit-login>先登录（保留已填内容）</button></div>
        <div class="sub-actions"><span id="subConsentHint" class="compose-consent-hint" hidden>提交前需勾选上方授权确认</span><span id="subErr" class="sub-err" role="status"></span><button class="ui-press" id="subGo" type="submit" hidden>提交审核</button></div>
        <section id="subSuccess" class="submit-success" aria-live="polite" hidden><span aria-hidden="true">✓</span><h3>已送审</h3><p id="subSuccessNote">可在「我的投稿」查看审核结果。</p>
          <div><button type="button" class="panel-action is-primary" data-my-submissions-open>查看我的投稿</button><button type="button" class="panel-action" data-bind-submission hidden>登录并绑定此投稿</button><button type="button" class="panel-action" data-submit-another>再投一条</button></div>
        </section>
      </form>
    </div>`;
  document.body.appendChild(template.content);
  return ready;
}
