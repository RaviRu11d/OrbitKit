import './style.css';
import { WorkerManager, type FormatInfo } from './core/workerManager';
import { renderFileInfo } from './viewers/metadataPanel';
import { createHduView } from './viewers/hduView';
import {
  createHomeView,
  installWindowFileDrop,
  type HomeView,
} from './viewers/homeView';
import { initThemeToggle } from './core/theme';
import { registerSW } from 'virtual:pwa-register';
const manager = new WorkerManager();
// Every DOM lookup happens once, here, at startup. Nothing else in this
// file may call getElementById / querySelector.
interface Layout {
  errorBanner: HTMLElement;
  errorMessage: HTMLElement;
  errorDismiss: HTMLButtonElement;
  filePicker: HTMLButtonElement;
  fileInput: HTMLInputElement;
  fileTree: HTMLElement;
  viewer: HTMLElement;
  fileInfo: HTMLElement;
  metadataCards: HTMLElement;
  themeToggle: HTMLButtonElement;
}

function getElements(): Layout {
  const ids: Record<keyof Layout, string> = {
    errorBanner: 'error-banner',
    errorMessage: 'error-message',
    errorDismiss: 'error-dismiss',
    filePicker: 'file-picker',
    fileInput: 'file-input',
    fileTree: 'file-tree',
    viewer: 'viewer',
    fileInfo: 'file-info',
    metadataCards: 'metadata-cards',
    themeToggle: 'theme-toggle',
  };
  const missing: string[] = [];
  const layout = {} as Record<keyof Layout, HTMLElement>;
  for (const key of Object.keys(ids) as Array<keyof Layout>) {
    const node = document.getElementById(ids[key]);
    if (node) {
      layout[key] = node as HTMLElement;
    } else {
      missing.push(`#${ids[key]}`);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing layout element${missing.length > 1 ? 's' : ''} ${missing.join(', ')} in index.html`,
    );
  }
  return layout as Layout;
}

const layout = getElements();

function showError(message: string): void {
  layout.errorMessage.textContent = message;
  layout.errorBanner.classList.remove('hidden');
}

function hideError(): void {
  layout.errorBanner.classList.add('hidden');
}
function showViewerMessage(text: string, className = ''): void {
  layout.viewer.textContent = '';
  const p = document.createElement('p');
  if (className !== '') {
    p.className = className;
  }
  p.textContent = text;
  layout.viewer.appendChild(p);
}

// HDU list, header cards, and the center pane are owned by hduView.
const hduView = createHduView({
  viewer: layout.viewer,
  list: layout.fileTree,
  cards: layout.metadataCards,
  requestPreview: (index, maxDim, slice) => manager.requestPreview(index, maxDim, slice),
  workerManager: manager,
  onError: showError,
});
let homeView: HomeView | null = null;

function showResult(info: FormatInfo): void {
  renderFileInfo(layout.fileInfo, info);
  if (info.fitsError) {
    showError(info.fitsError);
    hduView.clear();
    showViewerMessage('File identified, but FITS parsing failed.');
    return;
  }
  if (info.fits) {
    if (info.fits.hdus.length > 0) {
      hduView.setHdus(info.fits.hdus);
    } else {
      hduView.clear();
      showViewerMessage('No HDUs found in this file.');
    }
    return;
  }
  if (info.csv) {
    hduView.showCsv(info, info.csv);
    return;
  }
  hduView.clear();
  if (info.reason.startsWith('gzip:')) {
    showViewerMessage('Gzipped FITS is not supported yet.');
    return;
  }
  showViewerMessage('File identified. Parsing arrives in a later phase.');
}
async function handleFile(file: File): Promise<void> {
  homeView?.dispose();
  homeView = null;
  hduView.clear();
  showViewerMessage('Loading...', 'loading');
  try {
    const info = await manager.loadFile(file);
    showResult(info);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message !== 'superseded') {
      hduView.clear();
      showError(message);
    }
  }
}

function setupFilePicker(): void {
  const input = layout.fileInput;
  layout.filePicker.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) void handleFile(file);
  });
}

function main(): void {
  initThemeToggle(layout.themeToggle);
  layout.errorDismiss.addEventListener('click', hideError);
  setupFilePicker();
  homeView = createHomeView({
    container: layout.viewer,
    onPickFile: () => layout.fileInput.click(),
    onOpenFile: (file) => { void handleFile(file); },
  });
  installWindowFileDrop((file) => { void handleFile(file); }, () => homeView);
}

main();

// The service worker is only registered in production builds
// (import.meta.env.PROD is false in `vite dev`, so dev stays SW-free).
if (import.meta.env.PROD) {
  registerSW({ immediate: true });
}