/** Lets any signed-in surface open the header search without owning its state. */
export const OPEN_SEARCH_EVENT = "hp:open-search";
export const openSearch = () => window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
export const searchShortcutLabel = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
