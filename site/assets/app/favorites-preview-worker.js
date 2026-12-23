/* 只在大备份预览时创建，在本机计算，不访问浏览器存储或发出数据请求。 */
import { parseLibraryBackup, previewLibraryRestore } from './favorites-library-core.js';

self.onmessage = ({ data }) => {
  try {
    const backup = parseLibraryBackup(data.text, data.codexes);
    self.postMessage({ backup, ...previewLibraryRestore({ ...data, backup }) });
  } catch (error) {
    self.postMessage({ error: { code: error.code, message: error.message } });
  }
};
