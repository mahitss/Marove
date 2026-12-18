const THEME_STORAGE_KEY = "marove:theme";

export type Theme = "light" | "dark";

function getLocalStorage(): Storage | null {
  if (typeof globalThis === "undefined") {
    return null;
  }
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

/** Reads the persisted theme from localStorage, without side effects. */
export function getStoredTheme(): Theme | null {
  const storage = getLocalStorage();
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    if (raw === "light" || raw === "dark") {
      return raw;
    }
    return null;
  } catch {
    // localStorage unavailable or blocked; ignore.
    return null;
  }
}

/** Persists the chosen theme to localStorage. */
export function setStoredTheme(theme: Theme): void {
  const storage = getLocalStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // localStorage unavailable; ignore.
  }
}

/** Toggles the `dark` class on the document root element. */
export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") {
    return;
  }
  if (theme === "dark") {
    document.documentElement.classList.add("dark");
  } else {
    document.documentElement.classList.remove("dark");
  }
}
