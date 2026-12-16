import './style.css';
import { WorkerManager } from './core/workerManager';
import { registerSW } from 'virtual:pwa-register';

// Entry point and state wiring (Phase 0).
// Format routing happens in the worker; parsing arrives in later phases.

const manager = new WorkerManager();

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing layout element #${id} in index.html`);
  return node as T;
}

function showError(message: string): void {
  el('error-message').textContent = message;
  el('error-banner').classList.remove('hidden');
}

function hideError(): void {
  el('error-banner').classList.add('hidden');
}

function showLoading(): void {
  const viewer = el('viewer');
  viewer.textContent = '';
  const p = document.createElement('p');
  p.className = 'loading';
  p.textContent = 'Loading...';
  viewer.appendChild(p);
}

function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = unit === 0 ? String(value) : value.toFixed(1);
  return `${text} ${units[unit]}`;
}

function showResult(info: {
  format: string;
  reason: string;
  fileName: string;
  fileSize: number;
}): void {
  const meta = el('metadata');
  meta.textContent = '';
  const add = (label: string, value: string): void => {
    const row = document.createElement('div');
    row.className = 'meta-row';
    const key = document.createElement('span');
    key.className = 'meta-key';
    key.textContent = label;
    const val = document.createElement('span');
    val.textContent = value;
    row.append(key, val);
    meta.appendChild(row);
  };
  add('File name', info.fileName);
  add('Size', formatSize(info.fileSize));
  add('Format', info.format);
  add('Reason', info.reason);

  const viewer = el('viewer');
  viewer.textContent = '';
  const ok = document.createElement('p');
  ok.textContent = 'File identified. Parsing arrives in a later phase.';
  viewer.appendChild(ok);
}

async function handleFile(file: File): Promise<void> {
  hideError();
  showLoading();
  try {
    const info = await manager.loadFile(file);
    showResult(info);
  } catch (err) {
    el('viewer').textContent = '';
    const message = err instanceof Error ? err.message : String(err);
    if (message !== 'superseded') showError(message);
  }
}

function setupFilePicker(): void {
  const input = el<HTMLInputElement>('file-input');
  el('file-picker').addEventListener('click', () => input.click());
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
  el('error-dismiss').addEventListener('click', hideError);
  setupFilePicker();
  setupDragAndDrop();
}

main();

// The service worker is only registered in production builds
// (import.meta.env.PROD is false in `vite dev`, so dev stays SW-free).
if (import.meta.env.PROD) {
  registerSW({ immediate: true });
}
