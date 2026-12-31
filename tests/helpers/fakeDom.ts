export interface FakeEvent {
  type: string;
  target: FakeElement;
  currentTarget: FakeElement | null;
  key?: string;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

type Listener = (event: FakeEvent) => void;

export class FakeElement {
  tagName: string;
  className = "";
  textContent = "";
  title = "";
  type = "";
  id = "";
  tabIndex = -1;
  disabled = false;
  hidden = false;
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  listeners = new Map<string, Listener[]>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === "string") {
        const text = new FakeElement("#text");
        text.textContent = node;
        this.appendChild(text);
      } else {
        this.appendChild(node);
      }
    }
  }

  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement !== null) child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    if (this.parentElement === null) return;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(type, list.filter((item) => item !== listener));
  }

  dispatch(type: string, init: { key?: string; target?: FakeElement } = {}): FakeEvent {
    const event: FakeEvent = {
      type,
      target: init.target ?? this,
      currentTarget: this,
      key: init.key,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
    };
    let node: FakeElement | null = this;
    while (node !== null) {
      event.currentTarget = node;
      for (const listener of [...(node.listeners.get(type) ?? [])]) listener(event);
      if (event.propagationStopped) break;
      node = node.parentElement;
    }
    return event;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatch("click");
  }

  focus(): void {
    (document as unknown as FakeDocument).activeElement = this;
  }

  get isConnected(): boolean {
    let node: FakeElement | null = this;
    while (node !== null) {
      if (node === (document as unknown as FakeDocument).body) return true;
      node = node.parentElement;
    }
    return false;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const className = selector.startsWith(".") ? selector.slice(1) : null;
    const matches: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (className !== null && child.className.split(/\s+/).includes(className)) {
          matches.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return matches;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export class FakeDocument {
  body = new FakeElement("body");
  activeElement: FakeElement | null = null;
  listenerMap = new Map<string, Listener[]>();

  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName);
  }

  createTextNode(text: string): FakeElement {
    const node = new FakeElement("#text");
    node.textContent = text;
    return node;
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listenerMap.get(type) ?? [];
    list.push(listener);
    this.listenerMap.set(type, list);
  }

  removeEventListener(type: string, listener: Listener): void {
    const list = this.listenerMap.get(type) ?? [];
    this.listenerMap.set(type, list.filter((item) => item !== listener));
  }

  listenerCount(type: string): number {
    return this.listenerMap.get(type)?.length ?? 0;
  }

  press(key: string): void {
    const event: FakeEvent = {
      type: "keydown",
      target: this.body,
      currentTarget: null,
      key,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
    };
    for (const listener of [...(this.listenerMap.get("keydown") ?? [])]) listener(event);
  }
}
