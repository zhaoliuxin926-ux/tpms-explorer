/**
 * file-drop.ts — 拖拽 .tpmsproj 打开工程（v1.5-R2）
 * 仅拦截 .tpmsproj（不抢试验 CSV / 外部 STL 容器拖放）。
 */
import { flashToast } from './toast';

export function bindFileDrop(applyDesignFile: (text: string) => void): void {
  let depth = 0;
  let overlay: HTMLElement | null = null;

  const ensureOverlay = (): HTMLElement => {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'tpms-drop-overlay';
    overlay.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:9999', 'display:none',
      'pointer-events:none', 'align-items:center', 'justify-content:center',
      'background:rgba(8,145,178,0.12)', 'border:3px dashed rgba(8,145,178,0.65)',
      'font:700 1.1rem/1.4 system-ui,sans-serif', 'color:#0e7490',
    ].join(';');
    overlay.textContent = '松手打开 .tpmsproj 工程';
    document.body.appendChild(overlay);
    return overlay;
  };

  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer) return;
    e.preventDefault();
    depth++;
    e.dataTransfer.dropEffect = 'copy';
    ensureOverlay().style.display = 'flex';
  });
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0 && overlay) overlay.style.display = 'none';
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    if (overlay) overlay.style.display = 'none';
    const files = e.dataTransfer?.files;
    if (!files || !files.length) return;
    const f = Array.from(files).find((x) => x.name.toLowerCase().endsWith('.tpmsproj'));
    if (!f) return; // 其它拖放（CSV/STL）交还原有处理
    const rd = new FileReader();
    rd.onload = () => {
      try {
        applyDesignFile(String(rd.result ?? ''));
      } catch (err) {
        flashToast('打开工程失败：' + (err instanceof Error ? err.message : String(err)));
      }
    };
    rd.onerror = () => flashToast('打开工程失败：读取文件出错');
    rd.readAsText(f);
  });
}
