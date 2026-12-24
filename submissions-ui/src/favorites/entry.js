import { h, render } from 'vue';
import Organize from './Organize.vue';
import FolderDialog from './FolderDialog.vue';
import QuickReview from './QuickReview.vue';
import BatchBar from './BatchBar.vue';
import FolderMenu from './FolderMenu.vue';

// 遮罩和历史由主站持有。每个挂载点只接收当前可见的快照，撤权时同步清空视图。
export function mountFavorites(roots) {
  const view = (root, component) => props => render(props ? h(component, props) : null, root);
  return {
    organize: view(roots.organize, Organize),
    dialog: view(roots.dialog, FolderDialog),
    quick: view(roots.quick, QuickReview),
    batch: view(roots.batch, BatchBar),
    menu: view(roots.menu, FolderMenu),
  };
}
