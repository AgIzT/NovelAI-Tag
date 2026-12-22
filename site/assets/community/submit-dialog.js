// 仅供更新前的原生 submit.js 挂载。当前投稿器由 generated/composer.js 渲染。
import { loadDialogStyles, modelOptions, pickImageLabel } from './compose-display.js';
import { LIMITS, NSFW_SUBMISSIONS_CLOSED } from './constants.js';
import { SUBMISSION_LIMITS } from './submission-limits.js';

export function mountSubmitDialog() {
  const ready = loadDialogStyles();
  if (document.getElementById('submitMask')) return ready;
  const template = document.createElement('template');
  template.innerHTML = `
    <div id="submitMask" class="community-mask community-action-mask" role="dialog" aria-modal="true" aria-labelledby="submitTitle" hidden>
      <form id="submitForm" class="dialog-panel submit-panel compose-panel" novalidate>
        <header class="compose-head">
          <div class="compose-head-copy">
            <h2 id="submitTitle">投稿到社区绘集</h2>
            <p class="compose-nsfw-note">${NSFW_SUBMISSIONS_CLOSED}</p>
            <div id="subZone" class="compose-zone" hidden>
              <div class="seg-tabs compose-zone-seg" role="radiogroup" aria-label="投到哪个区">
                <button type="button" role="radio" data-zone="sfw" aria-checked="true">常规区</button>
                <button type="button" role="radio" data-zone="nsfw" aria-checked="false">NSFW 区</button>
              </div>
              <button type="button" class="compose-zone-more ui-press" data-zone-more aria-expanded="false" aria-controls="subZoneRules">细则</button>
            </div>
          </div>
          <button class="ui-press dialog-close" type="button" data-close-submit aria-label="关闭投稿弹窗">×</button>
        </header>
        <p class="compose-zone-tip" id="subZoneTip" hidden></p>
        <ul class="compose-zone-rules" id="subZoneRules" hidden></ul>
        <div class="guard-box compose-guard" id="subDraftGuard" role="alert" hidden>
          <b>现在有尚未提交的图片</b>
          <span>清空这份草稿并使用新的投稿来源？</span>
          <div class="guard-actions">
            <button type="button" class="panel-action is-danger is-sm" data-draft-replace>清空并使用新来源</button>
            <button type="button" class="panel-action is-sm" data-draft-keep>保留草稿</button>
          </div>
        </div>
        <div class="compose-context" id="subContext" hidden><span></span><button class="ui-press" type="button" aria-label="清除投稿来源">×</button></div>
        <div id="subEmptyWrap" class="compose-empty-wrap">
          <button id="subDrop" class="sub-drop ui-press" type="button">
            <span class="sub-drop-plus" aria-hidden="true">＋</span>
            <strong aria-live="polite">${pickImageLabel()}</strong>
            <span>可粘贴图片 · 最多 ${SUBMISSION_LIMITS.imageCount} 张 PNG、JPEG 或 WebP，单张 ${SUBMISSION_LIMITS.origBytes / 1024 / 1024} MB 以内，自动读取生成参数</span>
          </button>
        </div>
        <input id="subFile" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden>
        <div id="subWork" class="compose-work" hidden>
          <aside class="compose-sidebar sleek-scroll">
            <div class="compose-rail" id="subRail">
              <div class="compose-card">
                <div class="compose-card-media">
                  <button type="button" class="compose-card-cover ui-press" id="subSetCover" hidden>设为封面</button>
                  <img id="subPreviewImage" alt="当前图片的作品卡预览">
                </div>
                <div class="compose-card-caption"><b id="subPreviewTitle"></b><small id="subPreviewCredit"></small></div>
              </div>
              <div class="compose-thumbs-wrap" id="subDropSlot">
                <div id="subPreviews" class="sub-previews" aria-label="选择要编辑的图片"></div>
              </div>
            </div>
            <div class="compose-modes" id="subModes" hidden>
              <b id="subModeCount"></b>
              <div class="compose-segments" role="group" aria-label="多图投稿方式">
                <button class="ui-press" type="button" data-mode="set">合为套图</button><button class="ui-press" type="button" data-mode="batch">逐张投稿</button>
              </div>
            </div>
            <p id="subBatchLimit" class="inline-hint" hidden></p>
            <div class="compose-identity">
              <div class="compose-byline compose-byline-card" id="subByline">
                <div class="compose-byline-lead">
                  <span id="subBylineAvatar" aria-hidden="true"></span>
                  <div class="compose-byline-copy">
                    <b id="subBylineName">匿名投稿</b>
                    <small id="subBylineNote"></small>
                  </div>
                </div>
                <div class="compose-byline-tools">
                  <label class="compose-check" id="subAnonymousWrap" hidden><input type="checkbox" id="subAnonymous">本次匿名</label>
                  <button type="button" class="panel-action is-sm" data-submit-edit-profile hidden>编辑资料</button>
                </div>
              </div>
              <div id="subAccount" class="compose-account-strip" hidden><span></span><button type="button" class="panel-action is-sm" data-submit-login>登录以署名投稿</button></div>
            </div>
          </aside>
          <div class="compose-workspace sleek-scroll">
            <div class="compose-main">
              <div class="compose-fields">
                <div class="sub-field">
                  <div class="compose-field-head"><label for="subPrompt">正向提示词</label><span id="subPromptSrc" class="compose-signal"></span></div>
                  <textarea id="subPrompt" class="mono sleek-scroll" maxlength="${LIMITS.prompt}" rows="3" placeholder="填写与成品图对应的正向词"></textarea>
                </div>
                <div id="subParamChoice" class="compose-param-choice" hidden><button class="ui-press" type="button" data-use="source">带入来源词</button><button class="ui-press" type="button" data-use="image">恢复原图词</button></div>
                <div id="subCharacters"></div>
                <div class="sub-field" id="subModelField" hidden>
                  <div class="compose-field-head"><label for="subModel">所用模型</label><small>可选</small></div>
                  <select id="subModel">${modelOptions()}</select>
                </div>
                <div class="sub-field">
                  <div class="compose-field-head"><b id="subCategoryLabel">内容分类</b><small id="subCategoryHint"></small></div>
                  <div id="subCategoryList" class="sub-cat-list" role="group" aria-labelledby="subCategoryLabel"></div><input id="subCategory" type="hidden" value="整图分享">
                </div>
                <div class="sub-field"><label for="subTitle">作品标题</label><input type="text" id="subTitle" maxlength="60" placeholder="留空时自动命名"></div>
                <small id="subHint" class="compose-sensitive"></small>
              </div>
            </div>
            <div id="subBatch" class="compose-batch" hidden>
              <div id="subBatchRows"></div>
            </div>
            <div class="sub-field compose-preset-field">
              <div class="compose-field-head"><b id="subPresetTagsLabel">常用标签</b><small id="subPresetTagsHint">可选，最多 ${LIMITS.tags} 个</small></div>
              <div id="subPresetTags" class="sub-cat-list sub-preset-list" role="group" aria-labelledby="subPresetTagsLabel"></div>
            </div>
            <div class="compose-fold-pair">
              <details id="subMore" class="sub-more"><summary>负面提示词</summary>
                <div class="sub-more-body"><textarea aria-label="负面提示词" id="subNegative" class="compose-negative sleek-scroll" rows="3" maxlength="${LIMITS.negative}" placeholder="填写需要排除的内容（可选）"></textarea></div>
              </details>
              <details class="sub-more"><summary>创作说明与话题</summary><div class="sub-more-body">
                <div class="sub-field"><label for="subTags">话题标签</label><input type="text" id="subTags" maxlength="200" placeholder="多个标签用逗号分隔"></div>
                <div class="sub-field"><label for="subComment">创作说明</label><textarea id="subComment" class="sleek-scroll" rows="2" maxlength="500" placeholder="写点生成思路或参数心得（可选）"></textarea></div>
              </div></details>
            </div>
            <p id="subProgress" class="compose-progress" aria-live="polite"></p>
          </div>
        </div>
        <footer class="sub-actions" id="subActions">
          <label class="compose-consent" id="subConsentWrap" hidden>
            <input type="checkbox" id="subConsent">
            <span>我确认为本人生成或已获原作者授权，同意在本站公开展示并提供原图及参数。</span>
          </label>
          <div class="compose-submit-group">
            <span id="subErr" class="sub-err" role="status"></span>
            <button class="ui-press" id="subGo" type="submit" hidden><span>提交投稿</span></button>
          </div>
        </footer>
        <section id="subSuccess" class="submit-success" aria-live="polite" hidden><span aria-hidden="true">✓</span><h3>已提交</h3><p id="subSuccessNote">可在「我的投稿」查看结果。</p>
          <p id="subTodayNote" hidden></p>
          <p id="subClaimNote" hidden>加入账号后可跨设备管理，公开页面改用账号署名。</p>
          <div><button type="button" class="panel-action is-primary" data-my-submissions-open>查看我的投稿</button><button type="button" class="panel-action" data-bind-submission hidden>登录并绑定此投稿</button><button type="button" class="panel-action" data-submit-another>再投一条</button></div>
        </section>
      </form>
    </div>`;
  document.body.appendChild(template.content);
  return ready;
}
