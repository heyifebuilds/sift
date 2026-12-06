import { sha256Hex } from "../lib/sha256";
import { hasHiddenCharacters } from "./describe";
import { prefixFields, type Condition, type Side } from "./conditions";
import type { Rules } from "./types";

// Named definitions: what "paying" or "cancelled" means to one team, written
// once in the rules file and asked for by name.
//
//   "definitions": { "active": { "where": { "field": "last_order_date", "op": "within_days", "value": 90 } } }
//
// A condition asks for one with { "definition": "active" }. Across a join it
// also says which file: { "definition": "active", "on": "right" }.
//
// A reference is replaced by the saved condition before anything is counted,
// so both engines run the same plain condition and give the same number.

/** One saved definition. The condition is on one file's columns, written with
 * plain column names. */
export type Definition = {
  where: unknown;
  /** Plain English, for the person reading the rules file. */
  note?: string;
  /** Where the wording came from, e.g. the team's glossary page. */
  source?: string;
  /** The day a person approved it, YYYY-MM-DD. Written by `siftdata approve`. */
  approved?: string;
};

/** Where a counted condition came from, so a reader can tell an agreed number
 * from one made up for the occasion. */
export type Basis = {
  /** The definitions the condition used, by name, with a fingerprint of what
   * each meant at the time. */
  definitions: Array<{ name: string; id: string; unapproved?: true }>;
  /** True when any part of the condition was written for this call. */
  writtenForThisCall: boolean;
  note?: string;
};

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
/** A name is only there if the file wrote it. "constructor" and "__proto__"
 * are on every object, so a plain lookup would find them in an empty file. */
const has = (o: object, name: string) => Object.hasOwn(o, name);

/** The names of the definitions a raw condition asks for, anywhere in it. */
function references(c: unknown, out: string[] = []): string[] {
  if (!isObject(c)) return out;
  if ("definition" in c) {
    if (typeof c.definition === "string") out.push(c.definition);
    return out;
  }
  for (const key of ["all", "any"] as const) {
    if (Array.isArray(c[key])) (c[key] as unknown[]).forEach((x) => references(x, out));
  }
  if ("not" in c) references(c.not, out);
  return out;
}

/** Keys in sorted order all the way down, so the same meaning always gives
 * the same fingerprint however the file was typed. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (isObject(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
}

/** A short fingerprint of what a condition means. */
export function conditionId(c: unknown): string {
  return sha256Hex(JSON.stringify(canonical(c))).slice(0, 12);
}

function nameList(names: string[]): string {
  return names.length ? names.map((n) => `"${n}"`).join(", ") : "none";
}

/**
 * Check the shape of a definitions block: each has a name and a where, a
 * definition it uses exists, and none leads back to itself. Column names are
 * checked later, against the file, when the definition is used.
 */
export function validateDefinitions(block: unknown, at = "rules.definitions", alsoKnown: string[] = []): void {
  if (block === undefined) return;
  if (!isObject(block)) throw new Error(`${at} must map each name to {"where": <condition>}.`);
  for (const [name, d] of Object.entries(block)) {
    const here = `${at}.${name}`;
    if (name.trim() === "" || name !== name.trim()) throw new Error(`${at}: a definition's name must be non-empty, with no space at either end.`);
    if (hasHiddenCharacters(name)) throw new Error(`${at}: a definition's name can't hold a line break, a control character or a hidden character.`);
    if (name in Object.prototype) throw new Error(`${at}: a definition can't be called "${name}". Pick another name.`);
    if (!isObject(d)) throw new Error(`${here} must be an object like {"where": <condition>, "note": "..."}.`);
    if (!isObject(d.where)) {
      throw new Error(`${here} needs a "where" condition on the file's columns, as in sift_count, e.g. {"field": "status", "op": "eq", "value": "Paying"}.`);
    }
    if (d.note !== undefined && typeof d.note !== "string") throw new Error(`${here}.note must be text.`);
    if (d.source !== undefined && typeof d.source !== "string") throw new Error(`${here}.source must be text.`);
    if (d.approved !== undefined && (typeof d.approved !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.approved))) {
      throw new Error(`${here}.approved must be a date like 2026-12-05.`);
    }
    for (const k of Object.keys(d)) {
      if (!["where", "note", "source", "approved"].includes(k)) throw new Error(`${here} has an unknown key ${k}. A definition has where, and an optional note, source and approved date.`);
    }
    checkReferenceShape(d.where, `${here}.where`, false);
    for (const ref of references(d.where)) {
      if (!has(block, ref) && !alsoKnown.includes(ref)) throw new Error(`${here} uses a definition called "${ref}", which is not in the file. It has: ${nameList(Object.keys(block))}.`);
    }
  }
  // No definition may lead back to itself.
  const state = new Map<string, "open" | "done">();
  const visit = (name: string, trail: string[]) => {
    if (state.get(name) === "done") return;
    if (state.get(name) === "open") throw new Error(`${at}: ${[...trail, name].join(" uses ")}, so it never ends. A definition can't use itself.`);
    state.set(name, "open");
    for (const ref of references((block[name] as Raw).where)) if (has(block, ref)) visit(ref, [...trail, name]);
    state.set(name, "done");
  };
  for (const name of Object.keys(block)) visit(name, []);
}

/** A reference is {"definition": name}, plus "on" across a join, and nothing else. */
function checkReferenceShape(c: unknown, path: string, join: boolean): void {
  if (!isObject(c)) return; // the condition check says what is wrong with it
  if ("definition" in c) {
    if (typeof c.definition !== "string" || c.definition === "") throw new Error(`${path}.definition must be the name of a definition in the rules file.`);
    const allowed = join ? ["definition", "on"] : ["definition"];
    const extra = Object.keys(c).filter((k) => !allowed.includes(k));
    if (extra.length) {
      throw new Error(extra.includes("on")
        ? `${path}: "on" only goes with a definition across two files, in sift_match. Here the definition reads this file.`
        : `${path}: a definition is asked for by name alone, got ${extra.join(", ")} as well. To add a test, wrap both in "all".`);
    }
    if (join && c.on !== "left" && c.on !== "right") {
      throw new Error(`${path} needs "on": "left" or "right", the file the definition "${c.definition}" is read from.`);
    }
    return;
  }
  for (const key of ["all", "any"] as const) {
    if (Array.isArray(c[key])) (c[key] as unknown[]).forEach((x, i) => checkReferenceShape(x, `${path}.${key}[${i}]`, join));
  }
  if ("not" in c) checkReferenceShape(c.not, `${path}.not`, join);
}

export type Expanded = { condition: Condition; basis: Basis };

/**
 * Replace every definition a condition asks for with the saved condition.
 *
 * "single" is one file: fields are plain column names. "join" is across two
 * files: fields are left.<column> or right.<column>, and a definition says
 * which file it reads with "on".
 *
 * `proposed` holds definitions a person has not approved yet. They are only
 * read when a condition asks with {"proposed": name}, and the basis says so.
 */
export function expandCondition(
  raw: unknown,
  rules: Rules,
  mode: "single" | "join",
  path = "where",
  proposed?: Record<string, Definition>,
): Expanded {
  const saved = (rules.definitions ?? {}) as Record<string, Definition>;
  const used = new Map<string, { id: string; unapproved?: true }>();
  let adHoc = false;

  /** A saved definition's own condition, fully expanded, with plain column names. */
  const body = (name: string, from: Record<string, Definition>, trail: string[]): Condition => {
    if (trail.includes(name)) throw new Error(`${path}: ${[...trail, name].join(" uses ")}, so it never ends.`);
    const inner = (c: unknown): unknown => {
      if (!isObject(c)) return c;
      if ("definition" in c) return body(String(c.definition), lookup(String(c.definition), from, path), [...trail, name]);
      if (Array.isArray(c.all)) return { ...c, all: c.all.map(inner) };
      if (Array.isArray(c.any)) return { ...c, any: c.any.map(inner) };
      if ("not" in c) return { ...c, not: inner(c.not) };
      return c;
    };
    return inner(from[name].where) as Condition;
  };

  /** Which block a name inside a definition is read from: its own first. */
  const lookup = (name: string, own: Record<string, Definition>, at: string): Record<string, Definition> => {
    if (has(own, name)) return own;
    if (has(saved, name)) return saved;
    throw new Error(`${at}: no definition called "${name}". The rules file has: ${nameList(Object.keys(saved))}.`);
  };

  const walk = (c: unknown, at: string): unknown => {
    if (!isObject(c)) return c;
    const asksProposed = "proposed" in c;
    if ("definition" in c || asksProposed) {
      if (asksProposed) {
        const extra = Object.keys(c).filter((k) => !(mode === "join" ? ["proposed", "on"] : ["proposed"]).includes(k));
        if (typeof c.proposed !== "string" || extra.length) throw new Error(`${at}: a proposed definition is asked for as {"proposed": "name"}${mode === "join" ? ', with "on"' : ""}.`);
        if (!proposed) throw new Error(`${at} asks for the proposed definition "${c.proposed}", so the call needs proposals: the path of the proposals file.`);
      } else checkReferenceShape(c, at, mode === "join");
      const name = String(asksProposed ? c.proposed : c.definition);
      const from = asksProposed ? proposed! : saved;
      if (!has(from, name)) {
        if (asksProposed) throw new Error(`${at}: the proposals file has no definition called "${name}". It has: ${nameList(Object.keys(from))}.`);
        if (Object.keys(saved).length === 0) {
          throw new Error(`${at} asks for the definition "${name}", but ${Object.keys(rules).length === 0 ? "no rules file was given" : "the rules file has no definitions"}. Pass the rules file that holds it, or write the condition out.`);
        }
        throw new Error(`${at}: no definition called "${name}". The rules file has: ${nameList(Object.keys(saved))}.`);
      }
      const plain = body(name, from, []);
      used.set(asksProposed ? `proposed:${name}` : name, { id: conditionId(plain), ...(asksProposed ? { unapproved: true as const } : {}) });
      if (mode === "single") return plain;
      const side = c.on as Side;
      if (side !== "left" && side !== "right") throw new Error(`${at} needs "on": "left" or "right", the file the definition "${name}" is read from.`);
      return prefixFields(plain, side);
    }
    if (Array.isArray(c.all)) return { ...c, all: c.all.map((x, i) => walk(x, `${at}.all[${i}]`)) };
    if (Array.isArray(c.any)) return { ...c, any: c.any.map((x, i) => walk(x, `${at}.any[${i}]`)) };
    if ("not" in c) return { ...c, not: walk(c.not, `${at}.not`) };
    adHoc = true;
    return c;
  };

  const condition = walk(raw, path) as Condition;
  const definitions = [...used].map(([key, v]) => ({ name: key.replace(/^proposed:/, ""), ...v })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const basis: Basis = { definitions, writtenForThisCall: adHoc };
  const names = Object.keys(saved);
  if (definitions.some((d) => d.unapproved)) {
    basis.note = "This used a proposed definition nobody has approved yet. Show the number to the person so they can decide, and don't quote it as agreed.";
  } else if (adHoc && names.length > 0) {
    basis.note = definitions.length === 0
      ? `This condition was written for this call, not taken from the rules file's definitions (${names.join(", ")}). If it is meant to be one of them, ask for it by name.`
      : "Part of this condition was written for this call, on top of the definitions named.";
  }
  return { condition, basis };
}

/** Does the rules file hold any definitions? A basis is only worth showing
 * when there is something agreed to compare with. */
export function hasDefinitions(rules: Rules): boolean {
  return Object.keys(rules.definitions ?? {}).length > 0;
}

/** Row rules may use definitions too. Expand them once, as the rules load, so
 * every check runs the plain condition. */
export function expandRowRules(rules: Rules): void {
  if (!Array.isArray(rules.row_rules)) return;
  rules.row_rules = rules.row_rules.map((r, i) =>
    references(r?.must).length === 0 ? r : { ...r, must: expandCondition(r.must, rules, "single", `rules.row_rules[${i}] (${r.name}).must`).condition });
}
