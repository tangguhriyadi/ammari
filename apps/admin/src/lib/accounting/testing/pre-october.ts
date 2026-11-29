import { sql } from "drizzle-orm";
import type { TestTx } from "@ammari/db/test-utils";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import { contributionItems, isContributionPending, postOpeningBalance, proposeOpeningBalances } from "../opening-balance";

// Test-only (books-from-october.md S6): October 2026 cannot close while the Saldo awal proposal holds
// something from before 1 Oct and no contribution is posted. ammari_test may hold such rows left by
// other suites (a legacy purchase dated 1 Sep 2026, for one), so a test that closes October without
// being about the contribution posts it first, inside its own rolled-back transaction. Posts nothing
// when nothing is pending.

const SETTLED_AT = new Date("2026-12-08T05:00:00Z");

export async function postPendingContributionForTest(tx: TestTx, staffId?: string): Promise<void> {
  if (!(await isContributionPending(tx))) return;
  const actor = staffId ?? (await insertStaffUser(tx)).id;
  const items = contributionItems(await proposeOpeningBalances(tx));
  await postOpeningBalance(
    { proposals: items.map((item) => ({ key: item.key, confirmed: true, amount: String(item.amount), proposedAmount: item.amount })), lines: [], note: "Data uji sebelum 1 Oktober" },
    null,
    actor,
    tx,
    SETTLED_AT,
  );
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`set constraints all deferred`);
}
