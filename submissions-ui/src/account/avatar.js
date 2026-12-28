import { t as uiText } from '@site/app/ui-language.js';
import { shallowReactive } from 'vue';
import { clampCropState, exportCroppedAvatar, loadAvatarImageFile } from '@site/app/account-profile.js';

const centered = () => ({ zoom: 1, offsetX: 0, offsetY: 0 });

// 图片只保留在这次编辑内。换文件、改色卡和重置都会使旧解码回调失效。
export function useAvatar(initial, current) {
  let read = 0;
  const editor = shallowReactive({
    avatar: initial, image: null, crop: centered(), reading: false, error: '',
    choose(avatar) {
      read++;
      editor.reading = false;
      editor.error = '';
      editor.image = null;
      editor.avatar = avatar;
      editor.crop = centered();
    },
    async load(file) {
      if (!file) return;
      const ticket = ++read;
      editor.error = '';
      editor.reading = true;
      try {
        const image = await loadAvatarImageFile(file);
        if (!current() || ticket !== read) return;
        editor.image = image;
        editor.crop = centered();
      } catch (failure) {
        if (current() && ticket === read) editor.error = failure.message || uiText('图片读取失败');
      } finally {
        if (ticket === read) editor.reading = false;
      }
    },
    adjust(change) {
      if (!editor.image) return;
      const { width, height } = editor.image;
      editor.crop = clampCropState(width, height, change ? { ...editor.crop, ...change } : centered());
    },
    output() {
      if (!editor.image) return editor.avatar;
      const { img, width, height } = editor.image;
      return { kind: 'image', src: exportCroppedAvatar(img, width, height, editor.crop).dataUrl };
    },
  });
  return editor;
}
