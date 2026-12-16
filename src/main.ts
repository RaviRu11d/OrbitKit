import './style.css';

// Entry point and state wiring (Phase 0).
// Format routing (fileRouter), worker lifecycle (workerManager) and parsing
// (parse.worker) arrive in later tasks; nothing is parsed here yet.

function main(): void {
  const requiredIds = ['tree-pane', 'viewer-pane', 'metadata-pane'];
  for (const id of requiredIds) {
    if (!document.getElementById(id)) {
      throw new Error(`Missing layout element #${id} in index.html`);
    }
  }
}

main();
