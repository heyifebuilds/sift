// An email key is checked even with no rules file: an address with no domain
// or no @ can't be sent to. import_list_bad_emails.csv, 7 rows, by eye:
// fay@zeta (no dot in the domain) and eve.example.com (no @) are not usable,
// one blank, ADA@example.com repeats ada@example.com (keys compared trimmed and
// lowercased). Ready: ada, dee, gus = 3. Held: 4.
import { describe, expect, it } from "vitest";
import { prepareImport } from "./prepare";
import { at } from "./answerkey.testutil";

describe("prepare_import holds unusable emails without a rules file", () => {
  it("holds 4 of 7 with a reason each", async () => {
    const r = await prepareImport({ list: { file: at("import_list_bad_emails.csv"), key: "email" }, against: [] }, {});
    expect(r.reasons).toEqual({
      "blank email": 1,
      "email not usable": 2,
      "same email as an earlier row": 1,
    });
    expect(r).toMatchObject({ rows: 7, ready: 3, held: 4 });
  });
});
