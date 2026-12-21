const THEME_STORAGE_KEY = "orbitkit-theme";

type Theme = "light" | "dark";

function initialTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") {
      return stored;
    }
  } catch {
    // Storage can be unavailable; fall through to the OS preference.
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

/** Applies the initial theme and wires the button to toggle and persist it. */
export function initThemeToggle(button: HTMLButtonElement): void {
  let theme = initialTheme();

  const render = (): void => {
    const next = theme === "dark" ? "light" : "dark";
    applyTheme(theme);
    button.textContent = next === "dark" ? "Dark" : "Light";
    button.setAttribute("aria-label", `Switch to ${next} theme`);
  };

  button.addEventListener("click", () => {
    theme = theme === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // The theme still applies for this session when persistence fails.
    }
    render();
  });

  render();
}
