// Off-main-thread "after" score. Scoring the cleaned result re-profiles the
// whole dataset and runs the deep audit, which froze the tab for seconds on a
// 100k-row file every time a fix was ticked. The worker keeps a copy of the
// working dataset (sent once per file), so each tick only sends the approved
// ops, never the rows again.

import { applyOps } from "./lib/fixes";
import { profileDataset, scoreDataset } from "./lib/profile";
import { suggestFixesDeep } from "./lib/suggest";
import type { Dataset, FixOp } from "./lib/types";

type Msg =
  | { kind: "base"; baseId: number; dataset: Dataset }
  | { kind: "score"; baseId: number; seq: number; ops: FixOp[] };

const post = (msg: unknown) =>
  (self as unknown as { postMessage: (m: unknown) => void }).postMessage(msg);

let base: { id: number; dataset: Dataset } | null = null;

self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data;
  if (m.kind === "base") {
    base = { id: m.baseId, dataset: m.dataset };
    return;
  }
  if (!base || base.id !== m.baseId) {
    post({ seq: m.seq, ok: false });
    return;
  }
  try {
    const applied = applyOps(base.dataset, m.ops);
    const profiles = profileDataset(applied.dataset);
    const scorecard = scoreDataset(applied.dataset, profiles, suggestFixesDeep(applied.dataset, profiles));
    post({ seq: m.seq, ok: true, scorecard });
  } catch {
    post({ seq: m.seq, ok: false });
  }
};
