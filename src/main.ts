import './style.css';
import { WorkerManager, type FormatInfo } from './core/workerManager';
import {
  ALL_ACCEPTED_EXTENSIONS, getToolById, getToolForFormat, parseHashRoute,
  type HashRoute, type ToolFormat, type ToolSpec,
} from './core/toolRegistry';
import { renderFileInfo } from './viewers/metadataPanel';
import { createHduView } from './viewers/hduView';
import { createHomeView, installWindowFileDrop, type HomeView } from './viewers/homeView';
import { initThemeToggle } from './core/theme';
import { registerSW } from 'virtual:pwa-register';

const manager = new WorkerManager();
interface Layout {
  errorBanner: HTMLElement;
  errorMessage: HTMLElement;
  errorDismiss: HTMLButtonElement;
  filePicker: HTMLButtonElement;
  fileInput: HTMLInputElement;
  dashboardButton: HTMLButtonElement;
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
    dashboardButton: 'dashboard-button',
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
    if (node) layout[key] = node as HTMLElement;
    else missing.push(`#${ids[key]}`);
  }
  if (missing.length > 0) {
    throw new Error(`Missing layout element${missing.length > 1 ? 's' : ''} ${missing.join(', ')} in index.html`);
  }
  return layout as Layout;
}

const layout = getElements();

function showError(message: string): void {
  layout.errorMessage.textContent = message;
  layout.errorBanner.classList.remove('hidden');
}

function hideError(): void { layout.errorBanner.classList.add('hidden'); }

function showViewerMessage(text: string, className = ''): void {
  layout.viewer.textContent = '';
  const p = document.createElement('p');
  if (className !== '') p.className = className;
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
let route: HashRoute = { kind: 'dashboard' };
let fileOpen = false;
let loadToken = 0;

function updateChrome(): void {
  layout.dashboardButton.hidden = route.kind === 'dashboard' && !fileOpen;
}

function openPicker(tool: ToolSpec | null): void {
  layout.fileInput.accept = tool === null ? ALL_ACCEPTED_EXTENSIONS : tool.accept;
  layout.fileInput.click();
}

function syncToolRoute(tool: ToolSpec): void {
  // replaceState is silent (no hashchange), so the loaded file is not wiped.
  route = { kind: 'tool', toolId: tool.id };
  if (window.location.hash !== tool.route) history.replaceState(null, '', tool.route);
}

function showResult(info: FormatInfo): void {
  const tool = getToolForFormat(info.format as ToolFormat);
  if (tool !== null) syncToolRoute(tool);
  updateChrome();
  renderFileInfo(layout.fileInfo, info);
  if (info.fitsError) {
    showError(info.fitsError);
    hduView.clear();
    showViewerMessage('File identified, but FITS parsing failed.');
    return;
  }
  if (info.fits) {
    if (info.fits.hdus.length > 0) hduView.setHdus(info.fits.hdus);
    else { hduView.clear(); showViewerMessage('No HDUs found in this file.'); }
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

function clearWorkspace(): void {
  homeView?.dispose();
  homeView = null;
  hduView.clear();
  layout.fileInfo.textContent = '';
  hideError();
}

function mountHome(next: HashRoute): void {
  route = next;
  fileOpen = false;
  homeView = createHomeView({
    container: layout.viewer,
    route: next,
    onPickFile: (tool) => openPicker(tool),
    onOpenFile: (file) => { void handleFile(file); },
    onNavigate: (hash) => navigate(hash),
  });
  updateChrome();
}

function applyRoute(next: HashRoute): void {
  loadToken++;
  clearWorkspace();
  mountHome(next);
}

function navigate(hash: string): void {
  if (window.location.hash === hash) {
    applyRoute(parseHashRoute(hash));
    return;
  }
  window.location.hash = hash;
}

async function handleFile(file: File): Promise<void> {
  const token = ++loadToken;
  homeView?.dispose();
  homeView = null;
  hduView.clear();
  layout.fileInfo.textContent = '';
  hideError();
  fileOpen = true;
  updateChrome();
  showViewerMessage('Loading...', 'loading');
  try {
    const info = await manager.loadFile(file);
    if (token !== loadToken) return;
    showResult(info);
  } catch (err) {
    if (token !== loadToken) return;
    const message = err instanceof Error ? err.message : String(err);
    if (message !== 'superseded') {
      fileOpen = false;
      updateChrome();
      hduView.clear();
      showError(message);
    }
  }
}

function main(): void {
  initThemeToggle(layout.themeToggle);
  layout.errorDismiss.addEventListener('click', hideError);
  layout.dashboardButton.addEventListener('click', () => navigate('#/'));
  window.addEventListener('hashchange', () => {
    applyRoute(parseHashRoute(window.location.hash));
  });
  const input = layout.fileInput;
  input.accept = ALL_ACCEPTED_EXTENSIONS;
  const activeTool = (): ToolSpec | null =>
    route.kind === 'tool' ? getToolById(route.toolId) : null;
  layout.filePicker.addEventListener('click', () => openPicker(activeTool()));
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) void handleFile(file);
  });
  applyRoute(parseHashRoute(window.location.hash));
  installWindowFileDrop((file) => { void handleFile(file); }, () => homeView);
}

main();

// The service worker is only registered in production builds
// (import.meta.env.PROD is false in `vite dev`, so dev stays SW-free).
if (import.meta.env.PROD) {
  registerSW({ immediate: true });
}
