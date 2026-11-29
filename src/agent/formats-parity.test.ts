// Other file formats: the same data as Excel, JSON, JSON Lines or Parquet
// must give exactly the answer-key numbers the CSV gives.
import { describe, it } from "vitest";
import { loadRules } from "./rules";
import { profileTable } from "./profile";
import { countTable } from "./count";
import { matchTables } from "./match";
import { at, RULES_PATH, PRODUCT_CHECKS, COMMS_CHECKS, expectProfile, expectCount, expectProductMatch, expectCommsMatch } from "./answerkey.testutil";

const rules = loadRules(RULES_PATH);
const file = (name: string, fmt: string) => (fmt === "csv" ? at(`${name}.csv`) : at(`formats/${name}.${fmt}`));

describe.each(["csv", "xlsx", "json", "jsonl", "parquet"])("format: %s", (fmt) => {
  it("profile hits the answer key", async () => {
    expectProfile(await profileTable(file("crm_companies", fmt), rules));
  });
  it("count hits the answer key", async () => {
    expectCount(await countTable(file("crm_companies", fmt), rules));
  });
  it("CRM to product match hits the answer key", async () => {
    expectProductMatch(await matchTables({
      left: { file: file("crm_companies", fmt), key: "customer_id" },
      right: { file: file("product_accounts", fmt), key: "account_id" },
      checks: PRODUCT_CHECKS,
    }, rules));
  });
  it("CRM to comms match hits the answer key", async () => {
    expectCommsMatch(await matchTables({
      left: { file: file("crm_companies", fmt), key: "customer_id" },
      right: { file: file("comms_contacts", fmt), key: "customer_id" },
      checks: COMMS_CHECKS,
    }, rules));
  });
});

describe("mixed formats in one match", () => {
  it("Excel CRM to Parquet product still gives 1,010 and 64", async () => {
    expectProductMatch(await matchTables({
      left: { file: file("crm_companies", "xlsx"), key: "customer_id" },
      right: { file: file("product_accounts", "parquet"), key: "account_id" },
      checks: PRODUCT_CHECKS,
    }, rules));
  });
});
