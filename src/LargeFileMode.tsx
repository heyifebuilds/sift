import { useEffect, useRef, useState } from "react";
import { triggerDownload } from "./lib/export";
import { track } from "./lib/analytics";
import { reportProblem } from "./lib/errors";
import { revealWs } from "./lib/normalize";
import { count } from "./lib/summary";
import type { BigCleanOptions, BigPreview, BigProfile } from "./lib/bigfile";

// Large-file mode runs on DuckDB-WASM (loaded on demand). It profiles, previews
// and applies the SQL-expressible cleans to files too big for the in-memory
// engine, all locally.
export default function LargeFileMode({
  onBack,
  initialFile = null,
}: {
  onBack: () => void;
  // A file the normal flow handed over (the big-file offer), loaded on open.
  initialFile?: File | null;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [profile, setProfile] = useState<BigProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [preview, setPreview] = useState<BigPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [opts, setOpts] = useState<BigCleanOptions>({
    trim: true,
    blanks: true,
    casing: false,
    phones: true,
    dropEmpty: true,
    dedupe: true,
  });
  const inputRef = useRef<HTMLInputElement>(null);

  async function load(f: File) {
    if (!/\.(csv|tsv|txt)$/i.test(f.name)) {
      setError("Large-file mode handles CSV/TSV. For xlsx, use the normal flow.");
      return;
    }
    setError(null);
    setFile(f);
    setProfile(null);
    setLoading(true);
    try {
      const { profileLargeCsv } = await import("./lib/bigfile");
      setProfile(await profileLargeCsv(f));
    } catch (e) {
      reportProblem("large_file_failed", e, { file: f.name, stage: "profile" });
      setError(e instanceof Error ? e.message : "Could not read that file.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (initialFile) void load(initialFile);
    // Run once, for the file this view was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function clean() {
    if (!file) return;
    setCleaning(true);
    setError(null);
    try {
      const { cleanExportLargeCsv } = await import("./lib/bigfile");
      const blob = await cleanExportLargeCsv(file, opts);
      // Metering for the future big-file lane: row count only, never data.
      track("large_file_cleaned", { rows: profile?.rowCount ?? -1 });
      triggerDownload(blob, file.name.replace(/\.[^.]+$/, "") + "-cleaned.csv");
    } catch (e) {
      reportProblem("large_file_failed", e, { file: file.name, rows: profile?.rowCount, stage: "clean" });
      setError(e instanceof Error ? e.message : "Clean failed.");
    } finally {
      setCleaning(false);
    }
  }

  async function runPreview() {
    if (!file) return;
    setPreviewing(true);
    setError(null);
    try {
      const { previewLargeClean } = await import("./lib/bigfile");
      const p = await previewLargeClean(file, opts);
      track("large_file_previewed", { rows: p.total });
      setPreview(p);
    } catch (e) {
      reportProblem("large_file_failed", e, { file: file.name, rows: profile?.rowCount, stage: "preview" });
      setError(e instanceof Error ? e.message : "Preview failed.");
    } finally {
      setPreviewing(false);
    }
  }

  // Changing an option makes any existing preview stale.
  const toggle = (k: keyof BigCleanOptions) =>
    setOpts((o) => {
      setPreview(null);
      return { ...o, [k]: !o[k] };
    });

  return (
    <>
      <div className="diff-bar" style={{ marginTop: 0, marginBottom: 18 }}>
        <div className="diff-summary">
          <b>Large file mode</b> <span className="chip">beta</span> · DuckDB, fully local
        </div>
        <button className="btn" onClick={onBack}>
          ← Back
        </button>
      </div>

      {!profile && !loading && (
        <>
          <p className="mapper-intro" style={{ marginBottom: 18 }}>
            For CSV/TSV files too big for the normal flow (over 150MB, or hundreds of thousands of
            rows). It runs an in-browser SQL engine (DuckDB) that profiles and cleans millions of
            rows locally, bounded only by your browser's memory, with nothing uploaded. This mode
            covers trim, placeholder blanks, smart casing (emails lowercased, acronyms kept), phone
            normalisation, empty-row removal and de-duplication; dates, fuzzy merging and the
            readiness check are on the normal flow.
          </p>
          <div
            className={`dropzone${dragging ? " drag" : ""}`}
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) load(f);
            }}
          >
            <strong>Drop a large CSV here</strong>
            <span>or click to browse · processed locally with DuckDB</span>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.tsv,.txt"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) load(f);
              e.target.value = "";
            }}
          />
        </>
      )}

      {loading && (
        <div className="loading-state">
          <div className="loading-bar">
            <span />
          </div>
          <p>
            Reading and profiling your file locally with DuckDB.
            {file && file.size > 100 * 1024 * 1024
              ? ` That is ${Math.round(file.size / (1024 * 1024))}MB, so the first read can take a
                 moment. Nothing is uploaded.`
              : " Nothing is uploaded."}
          </p>
        </div>
      )}

      {error && <div className="error">{error}</div>}

      {profile && !loading && (
        <>
          <div className="panel panel-pad">
            <div className="scorecard">
              <div className="score-ring">
                <span className="num">{profile.rowCount.toLocaleString()}</span>
                <span className="lbl">rows</span>
              </div>
              <div className="stat-grid" style={{ gridTemplateColumns: "repeat(2,1fr)" }}>
                <div className="stat">
                  <div className="v">{profile.columns.length}</div>
                  <div className="k">columns</div>
                </div>
                <div className="stat">
                  <div className="v">{file?.name}</div>
                  <div className="k">file</div>
                </div>
              </div>
            </div>
          </div>

          <div className="panel panel-pad" style={{ marginTop: 18 }}>
            <p className="section-title">Column profile (from DuckDB)</p>
            {profile.columns.map((c) => (
              <div className="col-row" key={c.name}>
                <span className="type-tag">{c.type.toLowerCase().slice(0, 8)}</span>
                <span className="col-name">{c.name}</span>
                <span className="col-meta">
                  {c.missingPct}% missing · {c.distinct.toLocaleString()} distinct
                </span>
              </div>
            ))}
          </div>

          <div className="panel panel-pad" style={{ marginTop: 18 }}>
            <p className="section-title">Preview (first 50 rows)</p>
            <div className="diff-table-wrap">
              <table className="diff">
                <thead>
                  <tr>
                    {profile.preview.columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {profile.preview.rows.map((r, i) => (
                    <tr key={i}>
                      {r.map((v, j) => (
                        <td key={j}>{v || <span className="cell-empty">·</span>}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel panel-pad" style={{ marginTop: 18 }}>
            <p className="section-title">Clean and export</p>
            <div className="big-opts">
              <label className="toggle">
                <input type="checkbox" checked={opts.trim} onChange={() => toggle("trim")} />
                Trim whitespace from text columns
              </label>
              <label className="toggle">
                <input type="checkbox" checked={opts.blanks} onChange={() => toggle("blanks")} />
                Turn placeholder blanks (N/A, NULL, -) into empty
              </label>
              <label className="toggle">
                <input type="checkbox" checked={opts.casing} onChange={() => toggle("casing")} />
                Standardise casing (Title-Case text, lowercase emails, acronyms kept)
              </label>
              <label className="toggle">
                <input type="checkbox" checked={opts.phones} onChange={() => toggle("phones")} />
                Normalise phone numbers (columns named phone/mobile/tel/fax)
              </label>
              <label className="toggle">
                <input type="checkbox" checked={opts.dropEmpty} onChange={() => toggle("dropEmpty")} />
                Drop fully-empty rows
              </label>
              <label className="toggle">
                <input type="checkbox" checked={opts.dedupe} onChange={() => toggle("dedupe")} />
                Remove duplicate rows
              </label>
            </div>
            <div className="actions" style={{ marginTop: 18 }}>
              <button className="btn" disabled={previewing} onClick={runPreview}>
                {previewing ? "Checking a sample…" : "Preview changes"}
              </button>
              <button className="btn primary" disabled={cleaning} onClick={clean}>
                {cleaning ? "Cleaning…" : "Clean & download CSV"}
              </button>
            </div>

            {preview && (
              <div className="panel panel-pad" style={{ marginTop: 14 }}>
                <p className="section-title">
                  What this will do to {count(preview.total, "row")}
                </p>
                {preview.groups.length === 0 && preview.rowsRemoved === 0 ? (
                  <p className="mapper-intro">No changes with the current options.</p>
                ) : (
                  <div className="change-groups">
                    {preview.groups.map((g) => (
                      <div className="change-group" key={g.column}>
                        <div className="change-head">
                          <span className="change-title">
                            {g.op} in “{g.column}”
                          </span>
                          <span className="change-count">{count(g.changed, "cell")}</span>
                        </div>
                        <div className="change-examples">
                          {g.examples.map((e, i) => (
                            <div className="change-ex" key={i}>
                              <span className="cell-before">{revealWs(e.before) || "(empty)"}</span>
                              <span className="change-arrow">→</span>
                              {e.after === "" ? (
                                <span className="cell-empty">(empty)</span>
                              ) : (
                                <span className="cell-after">{e.after}</span>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                    {preview.rowsRemoved > 0 && (
                      <div className="change-group">
                        <div className="change-head">
                          <span className="change-title">Rows removed (empty / duplicate)</span>
                          <span className="change-count">
                            {count(preview.rowsRemoved, "row")}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                <p className="mapper-intro" style={{ marginTop: 10 }}>
                  Counts are exact across the whole file; the examples are real rows. Deterministic
                  SQL, no AI, nothing uploaded.
                </p>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
