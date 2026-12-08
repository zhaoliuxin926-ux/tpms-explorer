/**
 * 共享的文件下载工具
 * Web：浏览器下载；Desktop（runtime-adapter）：归档到当前工程 exports/ 或原生另存。
 */
import { isDesktop, exportFile } from '../platform/runtime-adapter';
import { flashToast } from '../ui/toast';

export function downloadBlob(blob: Blob, filename: string): void {
  if (isDesktop()) {
    void exportFile(blob, filename, 'exports').then((r) => {
      if (r.ok && r.path) flashToast(`已归档：${r.path}`);
      else if (!r.canceled) flashToast('导出失败：' + (r.error ?? '未知错误'));
    }).catch((e) => {
      flashToast('导出失败：' + (e instanceof Error ? e.message : String(e)));
    });
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** 文本下载（INP/polyMesh 等文本格式导出共用） */
export function downloadText(text: string, filename: string, mime: string): void {
  downloadBlob(new Blob([text], { type: mime }), filename);
}
