import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { TestTx } from "@ammari/db/test-utils";
import { insertStaffUser } from "@ammari/db/test-fixtures";
import type { StoredPrivateFile } from "@/lib/supplier-payments/store-upload";
import { contributionItems, isContributionPending, postOpeningBalance, proposeOpeningBalances } from "../opening-balance";

// Test-only (books-from-october.md S6): October 2026 cannot close while the Saldo awal proposal holds
// something from before 1 Oct and no contribution is posted. ammari_test may hold such rows left by
// other suites (a legacy purchase dated 1 Sep 2026, for one), so a test that closes October without
// being about the contribution posts it first, inside its own rolled-back transaction. Posts nothing
// when nothing is pending.

const SETTLED_AT = new Date("2026-12-08T05:00:00Z");

/** A journal attachment as store-upload.ts returns it (the object is never read in these tests): the
 * contribution needs at least one (S7). */
export function contributionFileForTest(): StoredPrivateFile {
  const id = randomUUID();
  const sha = id.replaceAll("-", "").padEnd(64, "d");
  return {
    id,
    purpose: "journal_attachment",
    storageKey: `test/journal_attachment/2026/12/${id}.jpg`,
    processed: {
      body: Buffer.from([1]),
      contentType: "image/jpeg",
      extension: "jpg",
      byteSize: 1,
      sha256: sha,
      originalFilename: "hitung-stok.jpg",
      originalContentType: "image/jpeg",
      originalByteSize: 1,
      originalSha256: sha,
      jpegQuality: 82,
    },
  };
}

export async function postPendingContributionForTest(tx: TestTx, staffId?: string): Promise<void> {
  if (!(await isContributionPending(tx))) return;
  const actor = staffId ?? (await insertStaffUser(tx)).id;
  const items = contributionItems(await proposeOpeningBalances(tx));
  await postOpeningBalance(
    { proposals: items.map((item) => ({ key: item.key, confirmed: true, amount: String(item.amount), proposedAmount: item.amount })), lines: [], note: "Data uji sebelum 1 Oktober" },
    contributionFileForTest(),
    actor,
    tx,
    SETTLED_AT,
  );
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`set constraints all deferred`);
}
