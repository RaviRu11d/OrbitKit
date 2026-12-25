/**
 * Accessible Ctrl+K / Cmd+K command palette: modal dialog with live
 * case-insensitive substring filtering over label, category, and keywords,
 * wrapping arrow navigation, Enter to run, Escape/backdrop to close, and
 * focus restore. Strict CSP: createElement + textContent only.
 */

export interface CommandItem {
  id: string;
  label: string;
  category: string;
  keywords?: string;
  run(): void;
}

export interface CommandPaletteOptions {
  /** Built fresh every time the palette opens. */
  getCommands(): readonly CommandItem[];
  /** Called before opening so another modal can close first. */
  beforeOpen?(): void;
  onClose?(): void;
}

export interface CommandPalette {
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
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

export function createCommandPalette(options: CommandPaletteOptions): CommandPalette {
  let isOpen = false;
  let opener: HTMLElement | null = null;
  let overlay: HTMLDivElement | null = null;
  let dialog: HTMLDivElement | null = null;
  let input!: HTMLInputElement;
  let list!: HTMLDivElement;
  let empty!: HTMLParagraphElement;
  let allCommands: readonly CommandItem[] = [];
  let filtered: CommandItem[] = [];
  let selected = 0;

  function execute(index: number): void {
    const command = filtered[index];
    if (command === undefined) return;
    close();
    command.run();
  }

  function renderList(): void {
    list.replaceChildren();
    empty.hidden = filtered.length > 0;
    if (filtered.length === 0) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    filtered.forEach((command, index) => {
      const active = index === selected;
      const option = make("div", active ? "palette-option is-selected" : "palette-option");
      option.id = `palette-option-${index}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(active));
      option.append(
        make("span", "palette-option-label", command.label),
        make("span", "palette-option-category", command.category),
      );
      option.addEventListener("click", () => execute(index));
      list.appendChild(option);
    });
    const activeElement = list.children[selected];
    if (activeElement instanceof HTMLElement) {
      input.setAttribute("aria-activedescendant", activeElement.id);
      activeElement.scrollIntoView({ block: "nearest" });
    }
  }

  function filterAndRender(): void {
    const query = input.value.trim().toLowerCase();
    filtered = allCommands.filter((command) => {
      const haystack = `${command.label} ${command.category} ${command.keywords ?? ""}`;
      return haystack.toLowerCase().includes(query);
    });
    if (filtered.length === 0) selected = 0;
    else selected = ((selected % filtered.length) + filtered.length) % filtered.length;
    renderList();
  }

  function onInputKeydown(event: KeyboardEvent): void {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (filtered.length === 0) return;
      selected = event.key === "ArrowDown"
        ? (selected + 1) % filtered.length
        : (selected - 1 + filtered.length) % filtered.length;
      renderList();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      execute(selected);
    }
  }

  function build(): void {
    overlay = make("div", "modal-backdrop palette-backdrop");
    overlay.hidden = true;
    dialog = make("div", "modal-dialog palette-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "palette-title");

    const header = make("div", "palette-header");
    const title = make("h2", "palette-title", "Command Palette");
    title.id = "palette-title";
    header.append(title, make("span", "palette-hint", "Esc to close"));

    input = make("input", "palette-input");
    input.type = "text";
    input.placeholder = "Type a command or search…";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", "palette-listbox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-labelledby", "palette-title");
    input.addEventListener("input", () => {
      selected = 0;
      filterAndRender();
    });
    input.addEventListener("keydown", onInputKeydown);

    list = make("div", "palette-list");
    list.id = "palette-listbox";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Commands");
    // Keep focus in the search input when clicking an option.
    list.addEventListener("mousedown", (event) => event.preventDefault());

    empty = make("p", "palette-empty", "No matching commands.");
    empty.hidden = true;

    dialog.append(header, input, list, empty);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    });
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay) close();
    });
  }

  function open(): void {
    if (isOpen) return;
    options.beforeOpen?.();
    if (overlay === null || dialog === null) build();
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    allCommands = options.getCommands();
    isOpen = true;
    if (overlay !== null) overlay.hidden = false;
    input.value = "";
    selected = 0;
    filterAndRender();
    input.focus();
  }

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    if (overlay !== null) overlay.hidden = true;
    options.onClose?.();
    const target = opener;
    opener = null;
    if (target !== null && target.isConnected) target.focus();
  }

  function toggle(): void {
    if (isOpen) close();
    else open();
  }

  document.addEventListener("keydown", (event) => {
    const isPaletteShortcut =
      (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k";
    if (!isPaletteShortcut) return;
    event.preventDefault();
    if (event.repeat) return;
    toggle();
  });

  return { open, close, toggle, isOpen: () => isOpen };
}
