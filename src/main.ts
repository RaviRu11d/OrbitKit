import './style.css';
import { WorkerManager } from './core/workerManager';
import type { FormatInfo } from './core/workerManager';
import type { HduSummary } from './parsers/fitsParser';
import { renderHduList, renderHduSummary } from './viewers/treeSidebar';
import { renderFileInfo, renderCards } from './viewers/metadataPanel';
import { registerSW } from 'virtual:pwa-register';

// Entry point and state wiring.
// Format routing happens in the worker; parsing arrives in later phases.

const manager = new WorkerManager();

// The HDU list currently shown (empty until a FITS file is loaded).
let currentHdus: HduSummary[] = [];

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

function showLoading(): void {
  const viewer = layout.viewer;
  viewer.textContent = '';
  const p = document.createElement('p');
  p.className = 'loading';
  p.textContent = 'Loading...';
  viewer.appendChild(p);
}

function showViewerMessage(text: string): void {
  const viewer = layout.viewer;
  viewer.textContent = '';
  const p = document.createElement('p');
  p.textContent = text;
  viewer.appendChild(p);
}

// Clear the HDU list and header-cards panes before loading a new file.
function clearHduViews(): void {
  layout.fileTree.textContent = '';
  layout.metadataCards.textContent = '';
}

// Render the HDU at `index` as selected: list, cards, and center summary.
function selectHdu(index: number): void {
  const hdu = currentHdus[index];
  renderHduList(layout.fileTree, currentHdus, index, selectHdu);
  renderCards(layout.metadataCards, hdu);
  renderHduSummary(layout.viewer, hdu);
}

function showResult(info: FormatInfo): void {
  renderFileInfo(layout.fileInfo, info);

  if (info.fitsError) {
    showError(info.fitsError);
    currentHdus = [];
    showViewerMessage('File identified, but FITS parsing failed.');
    return;
  }

  if (info.fits) {
    currentHdus = info.fits.hdus;
    if (currentHdus.length > 0) {
      selectHdu(0);
    } else {
      showViewerMessage('No HDUs found in this file.');
    }
    return;
  }

  currentHdus = [];
  if (info.reason.startsWith('gzip:')) {
    showViewerMessage('Gzipped FITS is not supported yet.');
    return;
  }
  showViewerMessage('File identified. Parsing arrives in a later phase.');
}

async function handleFile(file: File): Promise<void> {
  hideError();
  showLoading();
  clearHduViews();
  try {
    const info = await manager.loadFile(file);
    showResult(info);
  } catch (err) {
    showViewerMessage('');
    const message = err instanceof Error ? err.message : String(err);
    if (message !== 'superseded') showError(message);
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

function setupDragAndDrop(): void {
  document.addEventListener('dragover', (event) => event.preventDefault());
  document.addEventListener('drop', (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (file) void handleFile(file);
  });
}

function main(): void {
  layout.errorDismiss.addEventListener('click', hideError);
  setupFilePicker();
  setupDragAndDrop();
}

main();

// The service worker is only registered in production builds
// (import.meta.env.PROD is false in `vite dev`, so dev stays SW-free).
if (import.meta.env.PROD) {
  registerSW({ immediate: true });
}
