// Privacy settings. Sift never stores your rows or cells; the only things it can
// persist are recipes and templates (column names + fix steps, never your data).
// Private mode turns even that off, so nothing at all is written to the device.

const PRIVATE_KEY = "sift.privateMode";
const RECIPES_KEY = "sift.recipes.v1";
const TEMPLATES_KEY = "sift.templates.v1";

export function isPrivateMode(): boolean {
  try {
    return localStorage.getItem(PRIVATE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setPrivateMode(on: boolean): void {
  try {
    if (on) localStorage.setItem(PRIVATE_KEY, "1");
    else localStorage.removeItem(PRIVATE_KEY);
  } catch {
    // storage unavailable (e.g. hardened browser): treated as no-op
  }
}

// Wipe everything Sift has ever written to this device. The in-memory stores in
// recipe.ts / templates.ts reset on reload, so this covers the persisted side.
export function clearAllSavedData(): void {
  try {
    localStorage.removeItem(RECIPES_KEY);
    localStorage.removeItem(TEMPLATES_KEY);
  } catch {
    // ignore
  }
}
