// What Sift keeps on the device: recipes and target templates (column names
// and fix steps, never rows), and private mode, which keeps even those off disk.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FixSuggestion, FixType } from "./types";

// A plain in-memory localStorage, fresh for each test.
let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.resetModules(); // the private-mode memory stores start empty
});

const sug = (id: string, type: FixType, columnIndex: number | null): FixSuggestion =>
  ({ op: { id, type, columnIndex }, title: "", description: "", affected: 1, scope: "cell" }) as FixSuggestion;

describe("recipes", () => {
  it("remember columns by name and replay on a reordered file", async () => {
    const { buildRecipe, resolveRecipe } = await import("./recipe");
    const r = buildRecipe("  Monthly  ", [sug("a", "trim_whitespace", 1), sug("b", "dedupe_rows", null)], ["id", "email", "name"]);
    expect(r.name).toBe("Monthly");
    expect(r.fixes).toEqual([
      { type: "trim_whitespace", column: "email", params: undefined },
      { type: "dedupe_rows", column: null, params: undefined },
    ]);
    // Next month: email moved to column 0, and a new column arrived.
    const next = ["email", "phone", "id"];
    const res = resolveRecipe(r, [sug("x", "trim_whitespace", 1), sug("y", "trim_whitespace", 0), sug("z", "dedupe_rows", null)], next);
    expect(res.matchedIds).toEqual(["y", "z"]);
    expect(res.unmatched).toEqual([]);
  });

  it("report a step that finds nothing to do, never drop it silently", async () => {
    const { buildRecipe, resolveRecipe } = await import("./recipe");
    const r = buildRecipe("", [sug("a", "normalize_phone", 0)], ["phone"]);
    expect(r.name).toBe("Untitled recipe");
    const res = resolveRecipe(r, [sug("b", "trim_whitespace", 0)], ["mobile"]);
    expect(res.matchedIds).toEqual([]);
    expect(res.unmatched).toEqual([r.fixes[0]]);
  });

  it("map a saved column mapping by name, empty when a source is gone", async () => {
    const { resolveRecipeMapping } = await import("./recipe");
    const m = resolveRecipeMapping({ targetColumns: ["Email", "Name", "Notes"], sources: ["email", "full_name", null] }, ["full_name", "x", "email"]);
    expect(m.targetColumns).toEqual(["Email", "Name", "Notes"]);
    expect([...m.overrides]).toEqual([[0, 2], [1, 0], [2, null]]);
    const gone = resolveRecipeMapping({ targetColumns: ["Email"], sources: ["email"] }, ["mail"]);
    expect(gone.overrides.get(0)).toBeNull();
  });

  it("save newest first, replace by id, delete, and survive bad stored JSON", async () => {
    const { buildRecipe, deleteRecipe, listRecipes, saveRecipe } = await import("./recipe");
    const a = buildRecipe("a", [], []);
    const b = buildRecipe("b", [], []);
    saveRecipe(a);
    saveRecipe(b);
    expect(listRecipes().map((r) => r.name)).toEqual(["b", "a"]);
    saveRecipe({ ...a, name: "a2" });
    expect(listRecipes().map((r) => r.name)).toEqual(["a2", "b"]);
    expect(deleteRecipe(b.id).map((r) => r.name)).toEqual(["a2"]);
    store.set("sift.recipes.v1", "{not json");
    expect(listRecipes()).toEqual([]);
  });

  it("describe each step in words", async () => {
    const { describeFix } = await import("./recipe");
    expect(describeFix({ type: "trim_whitespace", column: "email" })).toBe("Trim whitespace · “email”");
    expect(describeFix({ type: "dedupe_rows", column: null })).toBe("Remove duplicate rows · whole table");
  });
});

describe("templates", () => {
  it("save, list newest first, delete", async () => {
    const { deleteTemplate, listTemplates, saveTemplate } = await import("./templates");
    const cols = ["First", "Last"];
    saveTemplate(" Salesforce / Contacts ", cols);
    cols.push("changed later");
    saveTemplate("", ["Email"]);
    const all = listTemplates();
    expect(all.map((t) => t.name)).toEqual(["Untitled template", "Salesforce / Contacts"]);
    expect(all[1].columns).toEqual(["First", "Last"]); // a copy, not the caller's array
    expect(deleteTemplate(all[0].id).map((t) => t.name)).toEqual(["Salesforce / Contacts"]);
  });
});

describe("private mode", () => {
  it("writes nothing to the device, and clear wipes what was saved before", async () => {
    const { setPrivateMode, isPrivateMode, clearAllSavedData } = await import("./settings");
    const { buildRecipe, listRecipes, saveRecipe } = await import("./recipe");
    const { listTemplates, saveTemplate } = await import("./templates");

    saveRecipe(buildRecipe("kept on disk", [], []));
    setPrivateMode(true);
    expect(isPrivateMode()).toBe(true);
    const before = new Map(store);
    saveRecipe(buildRecipe("session only", [], []));
    saveTemplate("session only", ["a"]);
    expect(store).toEqual(before); // nothing new written
    expect(listRecipes().map((r) => r.name)).toEqual(["session only"]);
    expect(listTemplates()).toHaveLength(1);

    setPrivateMode(false);
    expect(listRecipes().map((r) => r.name)).toEqual(["kept on disk"]);
    clearAllSavedData();
    expect(store.has("sift.recipes.v1")).toBe(false);
    expect(store.has("sift.templates.v1")).toBe(false);
  });

  it("is off, not an error, when storage is blocked", async () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } });
    const { isPrivateMode, setPrivateMode, clearAllSavedData } = await import("./settings");
    expect(isPrivateMode()).toBe(false);
    expect(() => setPrivateMode(true)).not.toThrow();
    expect(() => clearAllSavedData()).not.toThrow();
  });
});

describe("CSV download", () => {
  it("names the file and writes the rows as they are", async () => {
    const blobs: Blob[] = [];
    const clicked: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => (blobs.push(b as Blob), "blob:x"));
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.stubGlobal("document", {
      createElement: () => ({ href: "", download: "", click() { clicked.push(this.download); }, remove() {} }),
      body: { appendChild: () => {} },
    });
    const { downloadCsv, downloadCsvNamed } = await import("./export");
    downloadCsv({ columns: ["a", "b"], rows: [["1", "=x"], ["two, three", ""]] }, "leads.xlsx");
    downloadCsvNamed({ columns: ["a"], rows: [["1"]] }, "accounts.csv");
    expect(clicked).toEqual(["leads-cleaned.csv", "accounts.csv"]);
    expect(await blobs[0].text()).toBe('a,b\r\n1,=x\r\n"two, three",');
    expect(blobs[0].type).toBe("text/csv;charset=utf-8");
  });
});
