import "server-only";
import { eq } from "drizzle-orm";
import { midtransPayoutEmails } from "@ammari/db/schema";
import { defaultDb, writeAuditLog, type Database } from "@/lib/db";

// The one read of a stored payout email's bytes (docs/plans/midtrans-payout-email.md §8, §9.3), for the download
// route. Callers check accounting.view + accounting.manage. The download is audited; the bytes are never logged.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readMidtransPayoutRawEmail(emailId: string, actorStaffUserId: string, db: Database = defaultDb): Promise<{ raw: Buffer; fileName: string } | null> {
  if (!UUID.test(emailId)) return null;
  const [row] = await db
    .select({ payoutId: midtransPayoutEmails.payoutId, raw: midtransPayoutEmails.rawMime })
    .from(midtransPayoutEmails)
    .where(eq(midtransPayoutEmails.id, emailId));
  if (!row?.raw) return null;
  await writeAuditLog(db, { actorStaffUserId, action: "download_email", entityType: "midtrans_payout", entityId: row.payoutId ?? emailId, after: { emailId } });
  // The payout id is the parser's own `P<digits>`, safe in a header; otherwise the row id.
  return { raw: Buffer.from(row.raw), fileName: `midtrans-payout-${row.payoutId ?? emailId}.eml` };
}
