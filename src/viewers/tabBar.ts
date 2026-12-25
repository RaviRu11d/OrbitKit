/**
 * Accessible multi-file tab strip. Renders open tabs (hidden when empty),
 * supports click-to-activate, close buttons, middle-click close, and
 * roving-tabindex keyboard navigation (arrows, Home/End, Delete).
 */
import type { TabRecord } from "../core/tabModel";

export interface TabBarCallbacks {
  onActivate(id: string): void;
  onClose(id: string): void;
}

export interface TabBar {
  render(tabs: readonly TabRecord[], activeId: string | null): void;
  focusActive(): void;
}

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function tabTooltip(tab: TabRecord): string {
  const detail: string[] = [];
  if (tab.formatLabel !== "") detail.push(tab.formatLabel);
  if (tab.summary !== "") detail.push(tab.summary);
  if (tab.status === "loading") detail.push("Loading…");
  else if (tab.status === "error") detail.push("Failed to load");
  return detail.length === 0 ? tab.fileName : `${tab.fileName} — ${detail.join(" · ")}`;
}

export function createTabBar(
  element: HTMLElement,
  callbacks: TabBarCallbacks,
): TabBar {
  let currentTabs: readonly TabRecord[] = [];
  let currentActive: string | null = null;

  function focusTab(id: string | null): void {
    const tabs = element.querySelectorAll<HTMLElement>(".tab-tab");
    let target: HTMLElement | null = null;
    if (id !== null) {
      for (const candidate of tabs) {
        if (candidate.dataset.tabId === id) { target = candidate; break; }
      }
    }
    (target ?? tabs[0] ?? null)?.focus();
  }

  function buildTab(tab: TabRecord, active: boolean, roving: boolean): HTMLElement {
    const item = make("div", active ? "tab-item is-active" : "tab-item");
    item.setAttribute("role", "presentation");
    const tabButton = make("button", "tab-tab");
    tabButton.type = "button";
    tabButton.setAttribute("role", "tab");
    tabButton.setAttribute("aria-selected", String(active));
    tabButton.tabIndex = roving ? 0 : -1;
    tabButton.dataset.tabId = tab.id;
    tabButton.title = tabTooltip(tab);
    tabButton.appendChild(make("span", "tab-label", tab.label));
    if (tab.formatLabel !== "") {
      tabButton.appendChild(make("span", "tab-format", tab.formatLabel));
    }
    if (tab.status !== "ready") {
      const isError = tab.status === "error";
      const status = make("span", "tab-status", isError ? "!" : "…");
      status.classList.add(isError ? "is-error" : "is-loading");
      status.setAttribute("aria-hidden", "true");
      tabButton.appendChild(status);
    }
    tabButton.addEventListener("click", () => callbacks.onActivate(tab.id));

    const close = make("button", "tab-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", `Close ${tab.fileName}`);
    close.title = `Close ${tab.fileName}`;
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      callbacks.onClose(tab.id);
    });

    // Middle-click anywhere on the tab item closes it (and suppresses paste).
    item.addEventListener("mousedown", (event) => {
      if (event.button !== 1) return;
      event.preventDefault();
      callbacks.onClose(tab.id);
    });

    item.append(tabButton, close);
    return item;
  }

  element.addEventListener("keydown", (event) => {
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>(".tab-tab")
      : null;
    if (target === null) return;
    const id = target.dataset.tabId;
    if (id === undefined) return;
    if (event.key === "Delete") {
      event.preventDefault();
      callbacks.onClose(id);
      focusTab(currentActive ?? currentTabs[0]?.id ?? null);
      return;
    }
    const ids = currentTabs.map((tab) => tab.id);
    const index = ids.indexOf(id);
    if (index < 0) return;
    let nextIndex = -1;
    if (event.key === "ArrowLeft") nextIndex = (index - 1 + ids.length) % ids.length;
    else if (event.key === "ArrowRight") nextIndex = (index + 1) % ids.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = ids.length - 1;
    else return;
    event.preventDefault();
    const nextId = ids[nextIndex];
    callbacks.onActivate(nextId);
    focusTab(nextId);
  });

  return {
    render(tabs: readonly TabRecord[], activeId: string | null): void {
      const focusedItem = document.activeElement instanceof Element
        ? document.activeElement.closest<HTMLElement>(".tab-item")
        : null;
      const focusedId = focusedItem?.querySelector<HTMLElement>(".tab-tab")?.dataset.tabId ?? null;
      currentTabs = tabs;
      currentActive = activeId;
      element.hidden = tabs.length === 0;
      if (tabs.length === 0) {
        element.replaceChildren();
        return;
      }
      const rovingId = activeId ?? tabs[0].id;
      const fragment = document.createDocumentFragment();
      for (const tab of tabs) {
        fragment.appendChild(buildTab(tab, tab.id === activeId, tab.id === rovingId));
      }
      element.replaceChildren(fragment);
      if (focusedId !== null) {
        const stillOpen = currentTabs.some((tab) => tab.id === focusedId);
        focusTab(stillOpen ? focusedId : currentActive);
      }
    },

    focusActive(): void {
      focusTab(currentActive ?? currentTabs[0]?.id ?? null);
    },
  };
}
