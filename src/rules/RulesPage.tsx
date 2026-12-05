import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Op } from "../agent/conditions";
import { describeCondition } from "../agent/describe";
import type { Proposals } from "../agent/proposalscore";
import type { Rules } from "../agent/types";
import { parseFile } from "../lib/parse";
import type { Dataset } from "../lib/types";
import { canWriteBack, download, droppedFiles, pickFiles, saveNew, writeBack, type Handle, type Picked } from "./files";
import {
  buildRows, byColumn, bySurprise, EMPTY_PROPOSALS, fromSimple, isCount, isPending, nameProblem, needsValue, OP_WORDS, otherSettings,
  previewCount, proposeCondition, readJsonFile, readProposals, save, search, toSimple,
  type Count, type Decision, type Loaded, type NoCount, type Row, type Simple,
} from "./model";

// The rules page. One table: what the rules file says now against what is
// proposed, each with its count on the person's own file. Nothing is enforced
// until they approve it and save. Everything runs in this tab.

type RulesFile = { name: string; rules: Rules; handle?: Handle; opened: boolean };
type ProposalsFile = { name: string; raw: unknown; handle?: Handle };
type DataFile = { name: string; ds: Dataset; note?: string };

const fmt = (n: number) => n.toLocaleString("en-GB");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const KIND_WORD = { definition: "Definition", row_rule: "Row rule", setting: "Setting" } as const;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isData = (name: string) => /\.(csv|tsv|txt|xlsx|xls)$/i.test(name);

export function RulesPage() {
  const [rulesFile, setRulesFile] = useState<RulesFile>({ name: "rules.json", rules: {}, opened: false });
  const [propFile, setPropFile] = useState<ProposalsFile | null>(null);
  const [proposals, setProposals] = useState<Proposals>(EMPTY_PROPOSALS);
  const [data, setData] = useState<DataFile | null>(null);
  const [asOf, setAsOf] = useState("");
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [grouped, setGrouped] = useState(false);
  const [showApproved, setShowApproved] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<"definition" | "rule" | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const started = rulesFile.opened || propFile !== null || data !== null;
  const loaded: Loaded = useMemo(
    () => ({ rules: rulesFile.rules, proposals, data: data?.ds ?? null, asOf: asOf || null }),
    [rulesFile.rules, proposals, data, asOf],
  );
  const rows = useMemo(() => buildRows(loaded), [loaded]);
  const pending = useMemo(() => bySurprise(rows.filter(isPending)), [rows]);
  const approved = useMemo(() => rows.filter((r) => !isPending(r)), [rows]);
  const decided = pending.filter((r) => decisions[r.ref]).length;
  const yes = pending.filter((r) => decisions[r.ref] === "yes").length;
  const no = pending.filter((r) => decisions[r.ref] === "no").length;
  const needsDate = rows.some((r) => [r.now?.count, r.next?.count].some((c) => c && "why" in c && c.why === "needs_date"));

  // Leaving with decisions not saved loses them: ask first.
  useEffect(() => {
    if (decided === 0) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [decided]);

  const open = useCallback(async (picked: Picked[]) => {
    if (picked.length === 0) return;
    setProblem(null);
    setNotice(null);
    let nextRules: RulesFile | null = null;
    let nextProps: ProposalsFile | null = null;
    let nextData: DataFile | null = null;
    try {
      for (const { file, handle } of picked) {
        if (isData(file.name)) {
          const out = await parseFile(file);
          if (!out.ok) throw new Error(`${file.name}: ${out.error}`);
          nextData = { name: file.name, ds: out.dataset, ...(out.note ? { note: out.note } : {}) };
          continue;
        }
        const read = readJsonFile(await file.text(), file.name);
        if (read.is === "rules") nextRules = { name: file.name, rules: read.rules, handle, opened: true };
        else if (read.is === "proposals") nextProps = { name: file.name, raw: read.raw, handle };
        else throw new Error(`${file.name} is not a rules file, a proposals file or a data file (CSV or Excel).`);
      }
      const r = nextRules ?? rulesFile;
      const p = nextProps ?? propFile;
      // Proposals are checked against the rules they build on, so a change to
      // either file reads the proposals again. Edits made on the page go.
      const checked = nextRules || nextProps ? (p ? readProposals(p.raw, p.name, r.rules) : EMPTY_PROPOSALS) : null;
      if (nextRules) {
        setRulesFile(nextRules);
        setAsOf(nextRules.rules.as_of ?? "");
      }
      if (nextProps) setPropFile(nextProps);
      if (checked) {
        setProposals(checked);
        setDecisions({});
        setEditing(null);
      }
      if (nextData) setData(nextData);
    } catch (e) {
      setProblem(message(e));
    }
  }, [rulesFile, propFile]);

  const example = async () => {
    setBusy(true);
    try {
      const get = async (name: string, as: string) => {
        const res = await fetch(`/rules-example/${name}`);
        if (!res.ok) throw new Error("The example could not be loaded.");
        return { file: new File([await res.blob()], as) };
      };
      await open([await get("rules.json", "rules.example.json"), await get("proposals.json", "sift.proposals.json"), await get("companies.csv", "companies.csv")]);
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };

  const decide = (ref: string, d: Decision) => setDecisions((all) => {
    const next = { ...all };
    if (next[ref] === d) delete next[ref];
    else next[ref] = d;
    return next;
  });

  const propose = (ref: string, condition: unknown) => {
    setProposals(proposeCondition(loaded, ref, condition));
    // The meaning changed, so an earlier yes or no no longer stands.
    setDecisions(({ [ref]: _gone, ...rest }) => rest);
    setEditing(null);
    setAdding(null);
  };

  const doSave = async () => {
    setProblem(null);
    setBusy(true);
    try {
      const out = save(loaded, decisions, today());
      let rulesHandle = rulesFile.handle;
      let where = rulesFile.name;
      if (out.approved.length > 0) {
        if (rulesHandle) await writeBack(rulesHandle, out.rulesText);
        else {
          const made = await saveNew(rulesFile.name, out.rulesText);
          if (made === null) return; // the person closed the save box: nothing has changed
          if (made !== "downloaded") { rulesHandle = made; where = made.name; }
          else where = `${rulesFile.name} in your downloads`;
        }
      }
      let propsNote = "";
      if (propFile) {
        if (propFile.handle) await writeBack(propFile.handle, out.proposalsText);
        else {
          download(propFile.name, out.proposalsText);
          propsNote = ` The proposals file with what is left is in your downloads as ${propFile.name}.`;
        }
        setPropFile({ ...propFile, raw: out.proposals });
      }
      setRulesFile({ name: rulesHandle?.name ?? rulesFile.name, rules: out.rules, handle: rulesHandle, opened: true });
      setProposals(out.proposals);
      setDecisions({});
      setReviewing(false);
      const parts = [out.approved.length ? `${fmt(out.approved.length)} approved and written to ${where}` : "", out.rejected.length ? `${fmt(out.rejected.length)} dropped` : ""].filter(Boolean);
      setNotice(`Saved: ${parts.join(", ")}.${propsNote}${!rulesHandle && out.approved.length ? " Put the downloaded rules file where your agent reads it." : ""}`);
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };

  const drop = {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); setDropping(true); },
    onDragLeave: () => setDropping(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDropping(false);
      void droppedFiles(e.dataTransfer).then(open);
    },
  };
  const picker = (
    <input ref={input} type="file" multiple hidden accept=".json,.csv,.tsv,.txt,.xlsx,.xls"
      onChange={(e) => { void open([...(e.target.files ?? [])].map((file) => ({ file }))); e.target.value = ""; }} />
  );
  const pick = () => void pickFiles(input.current).then(open).catch((e) => setProblem(message(e)));

  const header = (
    <header className="hdr">
      <a className="mark" href="/">sift<span className="dot">.</span><span className="mono">Rules</span></a>
      <span className="crumbs mono">
        {started && <span>{rulesFile.opened ? rulesFile.name : "New rules file"}</span>}
        {data && <span>{data.name}, {fmt(data.ds.rows.length)} rows</span>}
        {started && <button className="mono" onClick={pick}>Open files</button>}
        <span className="local"><i />Nothing is uploaded</span>
      </span>
    </header>
  );

  if (!started) {
    return (
      <div className={dropping ? "dropping" : ""} {...drop} style={{ minHeight: "100vh" }}>
        {header}{picker}
        <main className="start">
          <p className="mono">Rules</p>
          <h1>Approve what your agent follows<span className="dot">.</span></h1>
          <p className="quiet">Your agent drafts rules and definitions. You read each one in plain English, see its number on your own file, and say yes or no. Only what you approve is enforced.</p>
          <div className="slots">
            <Slot n="1" title="The proposals file" text="What your agent drafted, usually sift.proposals.json." />
            <Slot n="2" title="Your rules file" text="If you have one. Leave it out to start a new one." />
            <Slot n="3" title="A data file" text="A CSV or Excel export, so each rule shows its count." />
          </div>
          <div className="start-actions">
            <button className="btn primary" onClick={pick}>Open files</button>
            <button className="btn" onClick={() => void example()} disabled={busy}>See an example</button>
            <span className="quiet" style={{ fontSize: 15 }}>or drop them anywhere on this page</span>
          </div>
          {problem && <Banner bad text={problem} close={() => setProblem(null)} />}
          <p className="dim" style={{ fontSize: 14, marginTop: 36 }}>
            Files are read in this tab and never sent anywhere. {canWriteBack() ? "Saving writes back to the files you opened." : "In this browser, saving downloads the new files; Chrome and Edge can write back to the ones you opened."}
          </p>
        </main>
      </div>
    );
  }

  const shownPending = search(pending, query);
  const shownApproved = search(approved, query);
  const approvedOpen = showApproved || (query.trim() !== "" && shownApproved.length > 0);
  const pendingSettings = pending.filter((r) => r.kind === "setting" && decisions[r.ref] !== "yes");
  const others = otherSettings(rulesFile.rules);
  const columns = data?.ds.columns ?? [];

  const renderRow = (r: Row) => (
    <RowView key={r.ref} row={r} decision={decisions[r.ref]} editing={editing === r.ref}
      onDecide={(d) => decide(r.ref, d)} onEdit={() => { setAdding(null); setEditing(editing === r.ref ? null : r.ref); }}
      editor={editing === r.ref && r.kind !== "setting" ? (
        <Editor kind={r.kind === "row_rule" ? "rule" : "definition"} start={r.condition} columns={columns} loaded={loaded}
          onUse={(c) => propose(r.ref, c)} onCancel={() => setEditing(null)} />
      ) : null} />
  );

  return (
    <div className={dropping ? "dropping" : ""} {...drop} style={{ minHeight: "100vh" }}>
      {header}{picker}
      <div className="shell">
        <aside className="rail">
          <dl>
            <div className="stat"><dt>Waiting</dt><dd>{fmt(pending.length)}</dd></div>
            <div className="stat"><dt>Decided</dt><dd>{fmt(decided)} of {fmt(pending.length)}</dd></div>
            <div className="bar"><i style={{ width: `${pending.length ? (decided / pending.length) * 100 : 0}%` }} /></div>
            <div className="stat"><dt>In the rules file</dt><dd>{fmt(approved.length)}</dd></div>
          </dl>
          <button className="btn go" disabled={pending.length === 0} onClick={() => setReviewing(true)}>Review one at a time</button>
          <button className="btn primary" disabled={decided === 0 || busy} onClick={() => void doSave()}>
            Save{yes ? ` ${fmt(yes)} approved` : no ? ` ${fmt(no)} dropped` : ""}
          </button>
          <p>
            {rulesFile.handle ? `Approved rules are dated and written to ${rulesFile.name} on this machine.`
              : canWriteBack() ? "Approved rules are dated and saved where you choose."
              : "Approved rules are dated and downloaded as a new rules file."}
            {no > 0 ? " Ones you said no to are dropped from the proposals file." : ""}
          </p>
        </aside>

        <main>
          <p className="mono">{pending.length === 0 ? "Nothing waiting" : `${fmt(pending.length)} waiting for you`}</p>
          <h1>What your agent has to follow<span className="dot">.</span></h1>
          <p className="quiet" style={{ maxWidth: "60ch" }}>
            Struck through is what the rules file says now. Under it is what is proposed, with the number it gives on your file. Nothing changes until you approve it and save.
          </p>

          {problem && <Banner bad text={problem} close={() => setProblem(null)} />}
          {notice && <Banner text={notice} close={() => setNotice(null)} />}
          {!data && <Banner text="No data file is open, so there are no numbers yet. Open a CSV or Excel export to see what each rule counts." action={["Open a file", pick]} />}
          {data?.note && <Banner text={`${data.name}: ${data.note}`} />}
          {needsDate && <Banner text="Some rules test a date, so they need a day to count from." action={["Use today", () => setAsOf(today())]} />}

          <div className="tools">
            <input className="field find" type="search" placeholder="Find a rule by name, column or wording" value={query}
              onChange={(e) => setQuery(e.target.value)} aria-label="Find a rule" />
            <span className="seg" role="group" aria-label="Order">
              <button aria-pressed={!grouped} onClick={() => setGrouped(false)}>Biggest change first</button>
              <button aria-pressed={grouped} onClick={() => setGrouped(true)}>By column</button>
            </span>
            <label className="mono">Count dates from
              <input className="field" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
            </label>
            <button className="btn small" onClick={() => { setEditing(null); setAdding(adding ? null : "definition"); }}>New definition</button>
          </div>

          {adding && (
            <div className="edit new">
              <Editor kind={adding} naming rows={rows} columns={columns} loaded={loaded}
                onKind={setAdding} onUse={(c, name) => propose(`${adding}:${name}`, c)} onCancel={() => setAdding(null)} />
            </div>
          )}

          <section className="grp" aria-label="Waiting for you">
            <div className="grp-h">
              <span className="mono">Waiting for you{query.trim() ? `: ${fmt(shownPending.length)} of ${fmt(pending.length)}` : ""}</span>
              {pendingSettings.length > 1 && (
                <button className="mono" onClick={() => setDecisions((all) => ({ ...all, ...Object.fromEntries(pendingSettings.map((r) => [r.ref, "yes" as const])) }))}>
                  Approve the {fmt(pendingSettings.length)} settings
                </button>
              )}
            </div>
            {shownPending.length === 0 && (
              <p className="empty">{pending.length === 0
                ? propFile ? "Every proposal has been dealt with." : "No proposals file is open. Open one, or edit a rule below."
                : "Nothing waiting matches that."}</p>
            )}
            {grouped
              ? byColumn(shownPending).map((g) => (
                <div key={g.group} style={{ marginTop: 22 }}>
                  <span className="mono dim">{g.group} · {fmt(g.rows.length)}</span>
                  {g.rows.map(renderRow)}
                </div>
              ))
              : shownPending.map(renderRow)}
          </section>

          <section className="grp" aria-label="In the rules file">
            <div className="grp-h">
              <span className="mono">{fmt(approved.length)} in the rules file, unchanged{query.trim() && shownApproved.length !== approved.length ? `: ${fmt(shownApproved.length)} match` : ""}</span>
              {approved.length > 0 && <button className="mono" aria-expanded={approvedOpen} onClick={() => setShowApproved(!approvedOpen)}>{approvedOpen ? "Hide" : "Show"}</button>}
            </div>
            {approvedOpen && (grouped
              ? byColumn(shownApproved).map((g) => (
                <div key={g.group} style={{ marginTop: 22 }}>
                  <span className="mono dim">{g.group} · {fmt(g.rows.length)}</span>
                  {g.rows.map(renderRow)}
                </div>
              ))
              : shownApproved.map(renderRow))}
            {approvedOpen && others.length > 0 && (
              <p className="dim" style={{ fontSize: 14, marginTop: 16 }}>
                Also in the file, and kept exactly as written: {others.join(", ")}.
              </p>
            )}
          </section>
        </main>
      </div>

      {reviewing && (
        <Review rows={pending} decisions={decisions} onDecide={decide} onClose={() => setReviewing(false)}
          onSave={() => void doSave()} busy={busy} />
      )}
    </div>
  );
}

function Slot({ n, title, text }: { n: string; title: string; text: string }) {
  return (
    <div className="slot">
      <span className="mono">{n}</span>
      <span><b>{title}</b><span className="d">{text}</span></span>
    </div>
  );
}

function Banner({ text, bad, close, action }: { text: string; bad?: boolean; close?: () => void; action?: [string, () => void] }) {
  return (
    <div className={`banner${bad ? " bad" : ""}`} role={bad ? "alert" : "status"}>
      <span>{text}</span>
      {action && <button className="mono" style={{ color: "var(--text)", whiteSpace: "nowrap" }} onClick={action[1]}>{action[0]}</button>}
      {close && <button aria-label="Dismiss" onClick={close}>×</button>}
    </div>
  );
}

function Sentence({ row, side }: { row: Row; side: "now" | "next" }) {
  const text = row[side]!.text;
  if (row.kind === "definition") return <>means: {text}.</>;
  if (row.kind === "row_rule") return <>Every row must have: {text}.</>;
  return <>{text}</>;
}

function CountCell({ row }: { row: Row }) {
  const shown = row.next?.count ?? row.now?.count;
  const was = row.next ? row.now?.count : undefined;
  if (!shown) return <span className="cnt" />;
  if (!isCount(shown)) return <span className="cnt"><span className="none">{shown.message}</span></span>;
  return (
    <span className="cnt">
      {fmt(shown.count)}
      <small>{row.what} · {shown.pct}</small>
      {isCount(was) && <small className="delta">was {fmt(was.count)}</small>}
      {shown.notes.map((n) => <span key={n} className="none" style={{ marginTop: 6 }}>{n}</span>)}
    </span>
  );
}

function RowView({ row, decision, editing, onDecide, onEdit, editor }: {
  row: Row; decision?: Decision; editing: boolean; onDecide: (d: Decision) => void; onEdit: () => void; editor: React.ReactNode;
}) {
  const waiting = isPending(row);
  return (
    <div className={`row${decision === "no" ? " done-no" : ""}`}>
      <span className="nm">{row.name}<small className="mono">{KIND_WORD[row.kind]}{row.status === "changes" ? " · change" : row.status === "new" ? " · new" : ""}</small></span>
      <span className="mean">
        {row.next && row.now && <span className="old"><Sentence row={row} side="now" /></span>}
        <Sentence row={row} side={row.next ? "next" : "now"} />
        {(row.note || row.source || row.approvedOn) && (
          <span className="src">
            {[row.note, row.source ? `From: ${row.source}` : "", row.approvedOn ? `Approved ${row.approvedOn}` : ""].filter(Boolean).join(" · ")}
          </span>
        )}
      </span>
      <CountCell row={row} />
      <span className="act">
        {(waiting || row.kind !== "setting") && (
          <span className="seg">
            {waiting && <button className="y" aria-pressed={decision === "yes"} onClick={() => onDecide("yes")}>Approve</button>}
            {row.kind !== "setting" && <button aria-pressed={editing} onClick={onEdit}>Edit</button>}
            {waiting && <button aria-pressed={decision === "no"} onClick={() => onDecide("no")}>No</button>}
          </span>
        )}
      </span>
      {editor && <div className="edit">{editor}</div>}
    </div>
  );
}

const BLANK: Simple = { join: "all", tests: [{ field: "", op: "eq", text: "" }] };

/** Write or change one condition, with its number as you type. */
function Editor({ kind, start, columns, loaded, naming, rows, onKind, onUse, onCancel }: {
  kind: "definition" | "rule"; start?: unknown; columns: string[]; loaded: Loaded; naming?: boolean; rows?: Row[];
  onKind?: (k: "definition" | "rule") => void; onUse: (condition: unknown, name: string) => void; onCancel: () => void;
}) {
  const first = start === undefined ? BLANK : toSimple(start);
  const [simple, setSimple] = useState<Simple | null>(first);
  const [json, setJson] = useState(() => (first ? "" : JSON.stringify(start, null, 2)));
  const [name, setName] = useState("");
  const [failed, setFailed] = useState<string | null>(null);

  let condition: unknown = null;
  let problem: string | null = null;
  try {
    condition = simple ? fromSimple(simple) : JSON.parse(json);
  } catch (e) {
    problem = simple ? message(e) : "That is not valid JSON yet.";
  }
  const preview: Count | NoCount | null = condition ? previewCount(loaded, kind, condition) : null;
  const nameWrong = naming ? nameProblem(name, kind, rows ?? []) : null;
  const blocked = problem !== null || nameWrong !== null || (preview !== null && "why" in preview && preview.why === "error");

  const setTest = (i: number, patch: Partial<Simple["tests"][number]>) =>
    setSimple((s) => s && { ...s, tests: s.tests.map((t, n) => (n === i ? { ...t, ...patch } : t)) });
  const use = () => {
    try {
      onUse(condition, name);
    } catch (e) {
      setFailed(message(e));
    }
  };

  return (
    <>
      {naming && (
        <div className="line">
          <select className="field" value={kind} onChange={(e) => onKind?.(e.target.value as "definition" | "rule")} aria-label="What to add">
            <option value="definition">New definition</option>
            <option value="rule">New row rule</option>
          </select>
          <input className="field val" placeholder={kind === "rule" ? "A short name, like: has an owner" : "The word your team uses, like: active"}
            value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" autoFocus />
          <span className="mono">{kind === "rule" ? "every row must have" : "means"}</span>
        </div>
      )}
      {simple ? (
        <>
          {simple.tests.map((t, i) => (
            <div className="line" key={i}>
              {i > 0 && (
                <select className="field" value={simple.join} onChange={(e) => setSimple({ ...simple, join: e.target.value as "all" | "any" })} aria-label="And or or">
                  <option value="all">and</option>
                  <option value="any">or</option>
                </select>
              )}
              {columns.length > 0 ? (
                <select className="field" value={t.field} onChange={(e) => setTest(i, { field: e.target.value, was: undefined })} aria-label="Column">
                  <option value="">Pick a column</option>
                  {!columns.includes(t.field) && t.field !== "" && <option value={t.field}>{t.field}</option>}
                  {columns.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              ) : (
                <input className="field" placeholder="column name" value={t.field} onChange={(e) => setTest(i, { field: e.target.value })} aria-label="Column" />
              )}
              <select className="field" value={t.op} onChange={(e) => setTest(i, { op: e.target.value as Op, was: undefined })} aria-label="Test">
                {OP_WORDS.map(([op, words]) => <option key={op} value={op}>{words}</option>)}
              </select>
              {needsValue(t.op) && (
                <input className="field val" value={t.text} onChange={(e) => setTest(i, { text: e.target.value })} aria-label="Value"
                  placeholder={t.op === "in" || t.op === "not_in" ? "values, with commas between" : "value"} />
              )}
              {simple.tests.length > 1 && (
                <button className="btn ghost small" onClick={() => setSimple({ ...simple, tests: simple.tests.filter((_, n) => n !== i) })} aria-label="Remove this test">Remove</button>
              )}
            </div>
          ))}
          <button className="btn ghost small" onClick={() => setSimple({ ...simple, tests: [...simple.tests, { field: "", op: "eq", text: "" }] })}>+ Add a test</button>
        </>
      ) : (
        <>
          <p className="say" style={{ marginTop: 0, marginBottom: 10 }}>This one is too involved for the boxes, so it is shown as written. Edit it here, in the same form the rules file uses.</p>
          <textarea className="field" value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} aria-label="Condition as JSON" />
        </>
      )}
      {condition !== null && problem === null && <p className="say">Reads as: {describeCondition(condition)}.</p>}
      <div className="foot">
        <button className="btn go small" disabled={blocked} onClick={use}>{naming ? "Add it" : "Use this"}</button>
        <button className="btn ghost small" onClick={onCancel}>Cancel</button>
        <span className="live" role="status">
          {failed ?? problem ?? nameWrong ?? (preview && (isCount(preview)
            ? <><b>{fmt(preview.count)}</b> of {fmt(preview.of)} {kind === "rule" ? "rows break it" : "rows meet it"} · {preview.pct}</>
            : preview.message))}
        </span>
      </div>
      <p className="say">It still needs your Approve before it is enforced.</p>
    </>
  );
}

/** One proposal per screen, with its number large. Y and N decide. */
function Review({ rows, decisions, onDecide, onClose, onSave, busy }: {
  rows: Row[]; decisions: Record<string, Decision>; onDecide: (ref: string, d: Decision) => void; onClose: () => void; onSave: () => void; busy: boolean;
}) {
  const [at, setAt] = useState(() => Math.max(0, rows.findIndex((r) => !decisions[r.ref])));
  const done = at >= rows.length;
  const row = rows[Math.min(at, rows.length - 1)];
  const yes = rows.filter((r) => decisions[r.ref] === "yes").length;
  const left = rows.filter((r) => !decisions[r.ref]).length;

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "escape") onClose();
      else if (k === "arrowleft") setAt((n) => Math.max(0, n - 1));
      else if (k === "arrowright") setAt((n) => Math.min(rows.length, n + 1));
      else if (!done && (k === "y" || k === "n")) {
        const d = k === "y" ? "yes" : "no";
        if (decisions[row.ref] !== d) onDecide(row.ref, d);
        setAt((n) => n + 1);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [rows, row, done, decisions, onDecide, onClose]);

  const choose = (d: Decision) => {
    if (decisions[row.ref] !== d) onDecide(row.ref, d);
    setAt(at + 1);
  };
  const shown = row.next?.count;
  const was = row.now?.count;

  return (
    <div className="focus" role="dialog" aria-modal="true" aria-label="Review one at a time">
      <div className="focus-top">
        <span className="mono">{done ? "Done" : `${fmt(at + 1)} of ${fmt(rows.length)}`}</span>
        <button className="btn ghost" onClick={onClose}>Back to the table <kbd>Esc</kbd></button>
      </div>
      <div className="bar" style={{ margin: "0 24px" }}><i style={{ width: `${(Math.min(at, rows.length) / rows.length) * 100}%` }} /></div>
      <div className="focus-mid">
        {done ? (
          <div className="focus-card">
            <p className="mono">That is all of them</p>
            <h2>{fmt(yes)} approved, {fmt(rows.length - yes - left)} dropped{left ? `, ${fmt(left)} skipped` : ""}.</h2>
            <p className="quiet" style={{ marginTop: 14 }}>Nothing is enforced until you save.</p>
            <div className="focus-actions">
              <button className="btn primary" disabled={busy || rows.length === left} onClick={onSave}>Save the rules file</button>
              <button className="btn" onClick={() => setAt(0)}>Go through them again</button>
            </div>
          </div>
        ) : (
          <div className="focus-card">
            <p className="mono">{KIND_WORD[row.kind]} · {row.status === "changes" ? "changes what is there" : "new"} · {row.name}</p>
            <h2>{row.kind === "definition" ? <>"{row.name}" <Sentence row={row} side="next" /></> : <Sentence row={row} side="next" />}</h2>
            {row.now && <span className="old">Now: <Sentence row={row} side="now" /></span>}
            {isCount(shown) ? (
              <>
                <p className="big">{fmt(shown.count)}</p>
                <p className="quiet" style={{ margin: 0 }}>
                  of {fmt(shown.of)} {row.what} · {shown.pct}
                  {isCount(was) && <span className="dot"> · was {fmt(was.count)}</span>}
                </p>
                {shown.notes.length > 0 && <ul>{shown.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
              </>
            ) : (
              <p className="quiet" style={{ marginTop: 28 }}>{shown ? shown.message : "This one has no number. Read the wording."}</p>
            )}
            {(row.note || row.source) && <p className="dim" style={{ fontSize: 15, marginTop: 18, marginBottom: 0 }}>{[row.note, row.source ? `From: ${row.source}` : ""].filter(Boolean).join(" · ")}</p>}
            <div className="focus-actions">
              <button className="btn primary" onClick={() => choose("yes")}>Approve <kbd>Y</kbd></button>
              <button className="btn" onClick={() => choose("no")}>No <kbd>N</kbd></button>
              {decisions[row.ref] && <span className="mono" style={{ alignSelf: "center" }}>You said {decisions[row.ref]}</span>}
            </div>
          </div>
        )}
      </div>
      <div className="focus-foot">
        <button className="btn ghost" disabled={at === 0} onClick={() => setAt(at - 1)}><kbd>←</kbd> Back</button>
        {!done && <button className="btn ghost" onClick={() => setAt(at + 1)}>Skip <kbd>→</kbd></button>}
      </div>
    </div>
  );
}
