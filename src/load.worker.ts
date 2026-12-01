// Off-main-thread loader. Parsing a large file and profiling every column is
// O(rows) work that would freeze the UI if done on the main thread. The worker
// does the whole initial pass (parse, profile, suggest, score) and posts back a
// ready-to-render result, so the app stays responsive on big files.

import { parseFile } from "./lib/parse";
import { profileDataset, scoreDataset } from "./lib/profile";
import { suggestFixesDeep } from "./lib/suggest";
import type { Dataset } from "./lib/types";

const post = (msg: unknown) =>
  (self as unknown as { postMessage: (m: unknown) => void }).postMessage(msg);

// Two modes: parse a File (initial load), or re-profile an already-built
// in-memory dataset (after a reshape / filter / score). Both run the heavy
// profile+suggest+score pass off the main thread so the UI never freezes.
type LoadMsg = { file: File } | { dataset: Dataset };

function emit(dataset: Dataset, includeDataset: boolean, note?: string) {
  const profiles = profileDataset(dataset);
  const suggestions = suggestFixesDeep(dataset, profiles);
  const scorecard = scoreDataset(dataset, profiles, suggestions);
  // In recompute mode the main thread already holds the dataset it sent, so we
  // don't echo it back — that halves the structured-clone cost on a big file.
  post(includeDataset ? { ok: true, dataset, profiles, suggestions, scorecard, note } : { ok: true, profiles, suggestions, scorecard });
}

self.onmessage = async (e: MessageEvent<LoadMsg>) => {
  try {
    if ("dataset" in e.data) {
      emit(e.data.dataset, false);
      return;
    }
    const outcome = await parseFile(e.data.file);
    if (!outcome.ok) {
      post({ ok: false, error: outcome.error });
      return;
    }
    emit(outcome.dataset, true, outcome.note);
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : "Could not read that file." });
  }
};
