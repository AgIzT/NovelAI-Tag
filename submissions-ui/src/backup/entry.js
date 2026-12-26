import { h, render } from 'vue';
import { createBackupController } from '@site/app/favorites-backup-controller.js';
import BackupForm from './BackupForm.vue';
import Feedback from './Feedback.vue';
import Confirm from './Confirm.vue';

export function mountBackup(panel, options) {
  const form = panel.querySelector('#favoritesBackupContent');
  const feedback = panel.querySelector('.favorites-backup-footer');
  const confirm = panel.querySelector('#favoritesReplaceConfirm');
  return createBackupController(panel, {
    ...options,
    render(model, actions) {
      render(h(BackupForm, { model, actions }), form);
      render(h(Feedback, { model, actions }), feedback);
      render(h(Confirm, { model, actions }), confirm);
    },
  });
}
