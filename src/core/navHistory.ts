/**
 * Pure navigation history state, MRU open-tab tracker, and Back/Forward target
 * resolver. Kept DOM-free so Vitest tests run without jsdom.
 */
import { getToolById, parseHashRoute, type HashRoute, type ToolId } from "./toolRegistry";

export type NavHistoryState =
  | { kind: "home"; route: "#/" }
  | { kind: "tab"; tabId: string; route: string }
  | { kind: "tool"; route: string };

export interface OpenTabNavInfo {
  id: string;
  route: string | null;
}

export type NavHistoryResolution =
  | { action: "home" }
  | { action: "tab"; tabId: string }
  | { action: "tool"; toolId: ToolId; route: string };

export interface HistoryLike {
  readonly state: unknown;
  pushState(data: unknown, unused: string, url?: string): void;
  replaceState(data: unknown, unused: string, url?: string): void;
}

export interface TabMru {
  touch(tabId: string): void;
  remove(tabId: string): void;
  order(): readonly string[];
  pickFallback(openTabs: readonly OpenTabNavInfo[], preferredRoute?: string | null): string | null;
}

export interface ResolveNavInput {
  state: NavHistoryState | null;
  hash: string;
  openTabs: readonly OpenTabNavInfo[];
  mruOrder: readonly string[];
  preferOpenTabOnNullState?: boolean;
}

export const homeHistoryState = (): NavHistoryState => ({ kind: "home", route: "#/" });
export const tabHistoryState = (tabId: string, route: string): NavHistoryState => ({ kind: "tab", tabId, route });
export const toolHistoryState = (route: string): NavHistoryState => ({ kind: "tool", route });
export const routeHistoryState = (target: HashRoute): NavHistoryState =>
  target.kind === "dashboard" ? homeHistoryState() : toolHistoryState(getToolById(target.toolId).route);

export function isResolutionActive(res: NavHistoryResolution, activeTabId: string | null, current: HashRoute): boolean {
  if (res.action === "tab") return activeTabId === res.tabId;
  if (activeTabId !== null) return false;
  return res.action === "home" ? current.kind === "dashboard" : current.kind === "tool" && current.toolId === res.toolId;
}

/** Validate an untrusted `history.state` object into a typed NavHistoryState. */
export function parseNavHistoryState(raw: unknown): NavHistoryState | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.kind === "home" && rec.route === "#/") return homeHistoryState();
  if (rec.kind === "tab" && typeof rec.tabId === "string" && rec.tabId !== "" && typeof rec.route === "string") {
    return tabHistoryState(rec.tabId, rec.route);
  }
  if (rec.kind === "tool" && typeof rec.route === "string") return toolHistoryState(rec.route);
  return null;
}

export function navHistoryStateEquals(a: NavHistoryState | null, b: NavHistoryState | null): boolean {
  if (a === null || b === null || a.kind !== b.kind || a.route !== b.route) return false;
  return a.kind === "tab" && b.kind === "tab" ? a.tabId === b.tabId : true;
}

/** Commit pushState/replaceState only when state or hash differs from current. */
export function commitNavHistory(
  historyObj: HistoryLike,
  mode: "push" | "replace",
  nextState: NavHistoryState,
  currentHash: string,
): boolean {
  const current = parseNavHistoryState(historyObj.state);
  if (navHistoryStateEquals(current, nextState) && currentHash === nextState.route) return false;
  if (mode === "push") historyObj.pushState(nextState, "", nextState.route);
  else historyObj.replaceState(nextState, "", nextState.route);
  return true;
}

function normalizedRouteOf(hashOrRoute: string | null | undefined): string | null {
  if (!hashOrRoute) return null;
  const parsed = parseHashRoute(hashOrRoute);
  return parsed.kind === "tool" ? getToolById(parsed.toolId).route : "#/";
}

/** Tracks recently activated open tab IDs (newest first) for closed-tab fallback. */
export function createTabMru(): TabMru {
  const recent: string[] = [];
  return {
    touch(tabId: string): void {
      const idx = recent.indexOf(tabId);
      if (idx >= 0) recent.splice(idx, 1);
      recent.unshift(tabId);
    },
    remove(tabId: string): void {
      const idx = recent.indexOf(tabId);
      if (idx >= 0) recent.splice(idx, 1);
    },
    order: (): readonly string[] => [...recent],
    pickFallback: (openTabs, preferredRoute) => pickFallbackTab(openTabs, recent, preferredRoute),
  };
}

function orderedOpenTabs(openTabs: readonly OpenTabNavInfo[], mruOrder: readonly string[]): OpenTabNavInfo[] {
  const byId = new Map(openTabs.map((t) => [t.id, t]));
  const ordered: OpenTabNavInfo[] = [];
  const seen = new Set<string>();
  for (const id of mruOrder) {
    const tab = byId.get(id);
    if (tab !== undefined && !seen.has(id)) { seen.add(id); ordered.push(tab); }
  }
  for (const tab of openTabs) if (!seen.has(tab.id)) ordered.push(tab);
  return ordered;
}

function pickFallbackTab(
  openTabs: readonly OpenTabNavInfo[],
  mruOrder: readonly string[],
  preferredRoute?: string | null,
): string | null {
  const ordered = orderedOpenTabs(openTabs, mruOrder);
  if (ordered.length === 0) return null;
  const target = normalizedRouteOf(preferredRoute);
  if (target !== null && target !== "#/") {
    const match = ordered.find((tab) => normalizedRouteOf(tab.route) === target);
    if (match !== undefined) return match.id;
  }
  return ordered[0].id;
}

function resolveToolOrHome(hashOrRoute: string): NavHistoryResolution {
  const parsed = parseHashRoute(hashOrRoute);
  if (parsed.kind === "dashboard") return { action: "home" };
  return { action: "tool", toolId: parsed.toolId, route: getToolById(parsed.toolId).route };
}

/** Resolve Back/Forward or hash navigation to a home, tab, or tool action. */
export function resolveNavigation(input: ResolveNavInput): NavHistoryResolution {
  const { state, hash, openTabs, mruOrder, preferOpenTabOnNullState = false } = input;
  const openSet = new Set(openTabs.map((tab) => tab.id));

  if (state?.kind === "home") return { action: "home" };
  if (state?.kind === "tool") return resolveToolOrHome(state.route || hash);
  if (state?.kind === "tab") {
    if (openSet.has(state.tabId)) return { action: "tab", tabId: state.tabId };
    const fallbackId = pickFallbackTab(openTabs, mruOrder, state.route);
    if (fallbackId !== null) return { action: "tab", tabId: fallbackId };
    return resolveToolOrHome(state.route || hash);
  }

  const parsed = parseHashRoute(hash);
  if (parsed.kind === "dashboard") return { action: "home" };
  const route = getToolById(parsed.toolId).route;
  const ordered = orderedOpenTabs(openTabs, mruOrder);
  const exactMatch = ordered.find((tab) => normalizedRouteOf(tab.route) === route);
  if (exactMatch !== undefined) return { action: "tab", tabId: exactMatch.id };
  if (preferOpenTabOnNullState && ordered.length > 0) return { action: "tab", tabId: ordered[0].id };
  return { action: "tool", toolId: parsed.toolId, route };
}
