import './style.css';
import {
  ALL_ACCEPTED_EXTENSIONS, getToolById, getToolForFormat, parseHashRoute,
  type HashRoute, type ToolFormat, type ToolSpec,
} from './core/toolRegistry';
import { createTabModel, shortenFileName } from './core/tabModel';
import {
  createTabSession, disposeTabSession, hideTabSession, renderTabResult,
  showTabMessage, showTabSession, tabFormatLabel, tabSummary,
  type TabHostPanes, type TabSession,
} from './core/tabSession';
import { renderFileInfo } from './viewers/metadataPanel';
import { createHomeView, installWindowFileDrop, type HomeView } from './viewers/homeView';
import { createTabBar } from './viewers/tabBar';
import { initThemeToggle } from './core/theme';
import { createShellExtras } from './core/shellExtras';
import { initPaneLayout } from './core/paneLayout';
import { registerSW } from 'virtual:pwa-register';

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
  paletteTrigger: HTMLButtonElement;
  tabBar: HTMLElement;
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
    paletteTrigger: 'command-palette-button',
    tabBar: 'tab-bar',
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
const paneLayout = initPaneLayout();
const panes: TabHostPanes = {
  viewer: layout.viewer,
  list: layout.fileTree,
  cards: layout.metadataCards,
};
const model = createTabModel();
const sessions = new Map<string, TabSession>();
let homeView: HomeView | null = null;
let homeHost: HTMLElement | null = null;
let route: HashRoute = { kind: 'dashboard' };
let extras: ReturnType<typeof createShellExtras> | null = null;

// Each session and home view now owns its own hosts inside the shared panes.
layout.viewer.textContent = '';
layout.fileTree.textContent = '';
layout.metadataCards.textContent = '';

function showError(message: string): void {
  layout.errorMessage.textContent = message;
  extras?.noteError(message);
  layout.errorBanner.classList.remove('hidden');
}

function hideError(): void { layout.errorBanner.classList.add('hidden'); }

function updateChrome(): void {
  const isDashboard = route.kind === 'dashboard' && model.activeId() === null;
  layout.dashboardButton.hidden = isDashboard;
  document.body.classList.toggle('is-dashboard', isDashboard);
}

function openPicker(tool: ToolSpec | null): void {
  layout.fileInput.accept = tool === null ? ALL_ACCEPTED_EXTENSIONS : tool.accept;
  layout.fileInput.click();
}

function renderTabs(): void { tabBar.render(model.tabs(), model.activeId()); }

function renderSessionChrome(session: TabSession): void {
  layout.fileInfo.textContent = '';
  if (session.info !== null) renderFileInfo(layout.fileInfo, session.info);
  if (session.error !== null) showError(session.error);
  else hideError();
}

function disposeHome(): void {
  homeView?.dispose();
  homeView = null;
  homeHost?.remove();
  homeHost = null;
}

function syncRouteToActiveTab(): void {
  const tab = model.active();
  if (tab === null || tab.toolId === null) return;
  const tool = getToolById(tab.toolId);
  route = { kind: 'tool', toolId: tool.id };
  // replaceState is silent (no hashchange), so the loaded state is not wiped.
  if (window.location.hash !== tool.route) history.replaceState(null, '', tool.route);
}

function showActiveTab(): void {
  const tab = model.active();
  const session = tab === null ? undefined : sessions.get(tab.id);
  if (tab === null || session === undefined) return;
  disposeHome();
  for (const [id, other] of sessions) {
    if (id !== tab.id) hideTabSession(other);
  }
  showTabSession(session);
  renderSessionChrome(session);
  syncRouteToActiveTab();
  renderTabs();
  updateChrome();
}

function showHome(next: HashRoute): void {
  route = next;
  model.activate(null);
  for (const session of sessions.values()) hideTabSession(session);
  disposeHome();
  homeHost = document.createElement('div');
  homeHost.className = 'home-host';
  layout.viewer.appendChild(homeHost);
  homeView = createHomeView({
    container: homeHost,
    route: next,
    onPickFile: (tool) => openPicker(tool),
    onOpenFile: (file) => { void openFile(file); },
    onNavigate: (hash) => navigate(hash),
  });
  layout.fileInfo.textContent = '';
  hideError();
  renderTabs();
  updateChrome();
}

function navigate(hash: string): void {
  if (window.location.hash === hash) {
    applyRoute(parseHashRoute(hash));
    return;
  }
  window.location.hash = hash;
}

function applyRoute(next: HashRoute): void {
  showHome(next);
}

async function openFile(file: File): Promise<void> {
  extras?.noteFile(file);
  const opened = model.open({ fileName: file.name, label: shortenFileName(file.name) });
  if (!opened.ok) {
    showError(opened.notice);
    return;
  }
  const tab = opened.tab;
  const session = createTabSession(tab.id, panes, {
    onError: (owner, message) => {
      owner.error = message;
      if (model.activeId() === owner.id) showError(message);
    },
  });
  sessions.set(tab.id, session);
  showActiveTab();
  showTabMessage(session, 'Loading...', 'loading');
  try {
    const info = await session.manager.loadFile(file);
    if (session.disposed) return;
    session.info = info;
    extras?.noteInfo(info);
    const loadError = info.fitsError ?? info.geotiffError ?? info.hierarchyError;
    if (loadError) session.error = loadError;
    const tool = getToolForFormat(info.format as ToolFormat);
    model.update(tab.id, {
      toolId: tool?.id ?? null,
      formatLabel: tabFormatLabel(info),
      summary: tabSummary(info),
      status: loadError ? 'error' : 'ready',
    });
    if (model.activeId() === tab.id) {
      renderTabResult(session, info);
      renderSessionChrome(session);
      syncRouteToActiveTab();
      updateChrome();
    }
    renderTabs();
  } catch (err) {
    if (session.disposed) return;
    const message = err instanceof Error ? err.message : String(err);
    if (message === 'superseded' || message === 'worker disposed') return;
    session.hduView.clear();
    session.error = message;
    showTabMessage(session, `Could not load file: ${message}`);
    model.update(tab.id, { status: 'error' });
    if (model.activeId() === tab.id) showError(message);
    renderTabs();
  }
}

function activateTab(id: string): void {
  if (model.activeId() === id) return;
  if (!model.activate(id)) return;
  showActiveTab();
}

function closeTab(id: string): void {
  const wasActive = model.activeId() === id;
  const result = model.close(id);
  if (result === null) return;
  const session = sessions.get(id);
  if (session !== undefined) {
    sessions.delete(id);
    disposeTabSession(session);
  }
  if (model.tabs().length === 0) {
    showHome({ kind: 'dashboard' });
    if (window.location.hash !== '#/') history.replaceState(null, '', '#/');
    return;
  }
  if (wasActive) showActiveTab();
  else {
    renderTabs();
    updateChrome();
  }
}

const tabBar = createTabBar(layout.tabBar, {
  onActivate: (id) => activateTab(id),
  onClose: (id) => closeTab(id),
});

function main(): void {
  initThemeToggle(layout.themeToggle);
  extras = createShellExtras({
    errorBanner: layout.errorBanner, errorDismiss: layout.errorDismiss,
    paletteButton: layout.paletteTrigger, themeToggle: layout.themeToggle,
    openFile: (file) => { void openFile(file); }, openPicker,
    navigate, activateTab, closeTab, paneLayout,
    getTabs: () => model.tabs(), getActiveTabId: () => model.activeId(),
  });
  layout.errorDismiss.addEventListener('click', () => {
    const active = model.active();
    const session = active === null ? undefined : sessions.get(active.id);
    if (session !== undefined) session.error = null;
    hideError();
  });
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
    if (file) void openFile(file);
  });
  renderTabs();
  applyRoute(parseHashRoute(window.location.hash));
  installWindowFileDrop((file) => { void openFile(file); }, () => homeView);
}

main();

// The service worker is only registered in production builds
// (import.meta.env.PROD is false in `vite dev`, so dev stays SW-free).
if (import.meta.env.PROD) {
  registerSW({ immediate: true });
}
