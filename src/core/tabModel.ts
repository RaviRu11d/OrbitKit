/**
 * Pure multi-file tab state for the workspace shell. Tracks ordered tabs,
 * the active tab, and close/neighbor rules. DOM-free so Vitest runs without
 * jsdom; each tab is a handle for one file and its own worker session.
 */
import type { ToolId } from "./toolRegistry";

export const MAX_OPEN_TABS = 8;

export type TabStatus = "loading" | "ready" | "error";

export interface TabRecord {
  id: string;
  label: string;
  toolId: ToolId | null;
  fileName: string;
  formatLabel: string;
  summary: string;
  status: TabStatus;
}

export interface OpenTabInput {
  fileName: string;
  toolId?: ToolId | null;
  formatLabel?: string;
  summary?: string;
  status?: TabStatus;
  label?: string;
}

export type OpenTabResult =
  | { ok: true; tab: TabRecord }
  | { ok: false; notice: string };

export interface CloseTabResult {
  closed: TabRecord;
  nextActiveId: string | null;
}

export interface TabPatch {
  label?: string;
  toolId?: ToolId | null;
  formatLabel?: string;
  summary?: string;
  status?: TabStatus;
}

export interface TabModel {
  tabs(): readonly TabRecord[];
  activeId(): string | null;
  active(): TabRecord | null;
  open(input: OpenTabInput): OpenTabResult;
  activate(id: string | null): boolean;
  close(id: string): CloseTabResult | null;
  update(id: string, patch: TabPatch): boolean;
}

const MAX_TAB_LABEL = 26;

/** Short display name that keeps the extension intact for long file names. */
export function shortenFileName(fileName: string, maxLength = MAX_TAB_LABEL): string {
  if (fileName.length <= maxLength) return fileName;
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 && fileName.length - dot <= 8 ? fileName.slice(dot) : "";
  const budget = maxLength - ext.length - 1;
  if (budget < 1) return fileName.slice(0, Math.max(1, maxLength - 1)) + "…";
  return `${fileName.slice(0, budget).trimEnd()}…${ext}`;
}

export function createTabModel(): TabModel {
  const tabs: TabRecord[] = [];
  let activeId: string | null = null;
  let nextId = 0;

  const find = (id: string): TabRecord | undefined =>
    tabs.find((tab) => tab.id === id);

  return {
    tabs(): readonly TabRecord[] {
      return [...tabs];
    },

    activeId(): string | null {
      return activeId;
    },

    active(): TabRecord | null {
      return activeId === null ? null : find(activeId) ?? null;
    },

    open(input: OpenTabInput): OpenTabResult {
      if (tabs.length >= MAX_OPEN_TABS) {
        return {
          ok: false,
          notice:
            `You can have up to ${MAX_OPEN_TABS} open files at once. ` +
            "Close a tab to open another file.",
        };
      }
      const tab: TabRecord = {
        id: `tab-${++nextId}`,
        label: input.label ?? shortenFileName(input.fileName),
        toolId: input.toolId ?? null,
        fileName: input.fileName,
        formatLabel: input.formatLabel ?? "",
        summary: input.summary ?? "",
        status: input.status ?? "loading",
      };
      tabs.push(tab);
      activeId = tab.id;
      return { ok: true, tab };
    },

    activate(id: string | null): boolean {
      if (id === null) {
        activeId = null;
        return true;
      }
      if (find(id) === undefined) return false;
      activeId = id;
      return true;
    },

    close(id: string): CloseTabResult | null {
      const index = tabs.findIndex((tab) => tab.id === id);
      if (index < 0) return null;
      const [closed] = tabs.splice(index, 1);
      if (activeId === id) {
        // Right neighbor first, then left neighbor; null means no tabs left.
        activeId = tabs[index]?.id ?? tabs[index - 1]?.id ?? null;
      }
      return { closed, nextActiveId: activeId };
    },

    update(id: string, patch: TabPatch): boolean {
      const tab = find(id);
      if (tab === undefined) return false;
      if (patch.label !== undefined) tab.label = patch.label;
      if (patch.toolId !== undefined) tab.toolId = patch.toolId;
      if (patch.formatLabel !== undefined) tab.formatLabel = patch.formatLabel;
      if (patch.summary !== undefined) tab.summary = patch.summary;
      if (patch.status !== undefined) tab.status = patch.status;
      return true;
    },
  };
}
