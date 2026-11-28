// Saved target templates. When you drop a destination CRM's export, Sift asks
// where it's from and stores its column schema, so next time you can pick
// "Salesforce / Contacts" from a list instead of hunting for the file again.

import { isPrivateMode } from "./settings";

export type SavedTemplate = {
  id: string;
  name: string; // where it's from, e.g. "Salesforce / Contacts"
  columns: string[];
  createdAt: string;
};

const STORAGE_KEY = "sift.templates.v1";

// In private mode, saved templates live only in memory for the session.
let memTemplates: SavedTemplate[] = [];

export function listTemplates(): SavedTemplate[] {
  if (isPrivateMode()) return memTemplates;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedTemplate[]) : [];
  } catch {
    return [];
  }
}

export function saveTemplate(name: string, columns: string[]): SavedTemplate[] {
  const template: SavedTemplate = {
    id: `t_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    name: name.trim() || "Untitled template",
    columns: columns.slice(),
    createdAt: new Date().toISOString(),
  };
  const all = listTemplates();
  all.unshift(template);
  if (isPrivateMode()) {
    memTemplates = all;
  } else {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  }
  return all;
}

export function deleteTemplate(id: string): SavedTemplate[] {
  const all = listTemplates().filter((t) => t.id !== id);
  if (isPrivateMode()) {
    memTemplates = all;
  } else {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  }
  return all;
}
