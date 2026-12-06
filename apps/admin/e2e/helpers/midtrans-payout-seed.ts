import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";

// The rows midtrans-payouts.spec.ts needs and no screen can create (a payout email only enters through a real
// Midtrans signature). Written straight into `ammari_e2e`, which global-setup resets on every run. All made up.

export interface PayoutSeed {
  /** A pending payout whose gross is 50.000 above the open Piutang Midtrans. */
  approvePayoutId: string;
  approveEmailId: string;
  /** A payout held for its expired signature, marked manual by the spec. */
  expiredPayoutId: string;
  expiredEmailId: string;
  /** A payout held for its expired signature, rejected and then un-rejected by the spec. */
  rejectPayoutId: string;
  rejectEmailId: string;
  /** The manual journal that "booked" the expired one (Dr 1-1201 / Cr 4-1101). */
  manualJournalNo: string;
  manualJournalId: string;
}

export interface PayoutSeedPlan {
  tag: string;
  approvePayoutId: string;
  expiredPayoutId: string;
  rejectPayoutId: string;
  fundedOn: string;
  emailOn: string;
  journalSeq: number;
}

function e2eDatabaseUrl(): string {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const url = new URL(process.env.DATABASE_URL ?? "");
  url.pathname = "/ammari_e2e";
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error(`Refusing to seed e2e payouts on "${url.hostname}"`);
  return url.toString();
}

function ids(plan: PayoutSeedPlan) {
  return { approvePayoutId: plan.approvePayoutId, expiredPayoutId: plan.expiredPayoutId, rejectPayoutId: plan.rejectPayoutId };
}

export async function seedMidtransPayouts(staffEmail: string, plans: PayoutSeedPlan[]): Promise<PayoutSeed[]> {
  // Set before the first @ammari/db import: its client reads DATABASE_URL when the module is evaluated.
  process.env.DATABASE_URL = e2eDatabaseUrl();
  const { db } = await import("@ammari/db");
  const { journalEntries, journalLines, midtransPayoutEmails, midtransPayoutSettings, staffUsers } = await import("@ammari/db/schema");
  const { eq, sql } = await import("drizzle-orm");
  const [{ name } = { name: "" }] = (await db.execute(sql`select current_database() as name`)) as unknown as { name: string }[];
  if (name !== "ammari_e2e") throw new Error(`Refusing to seed e2e payouts into "${name}"`);

  const [staff] = await db.select({ id: staffUsers.id }).from(staffUsers).where(eq(staffUsers.email, staffEmail));
  if (!staff) throw new Error("the e2e payout owner is not seeded");
  const settings = { bankName: "BCA", accountName: "Toko Contoh E2E", accountLast4: "5678" };
  await db.insert(midtransPayoutSettings).values(settings).onConflictDoUpdate({ target: midtransPayoutSettings.id, set: settings });

  const seeds: PayoutSeed[] = [];
  for (const plan of plans) {
    seeds.push(
      await db.transaction(async (tx) => {
        // A retried or restarted worker runs beforeAll again: the rows of the first run are reused.
        const find = async (payoutId: string) => (await tx.select({ id: midtransPayoutEmails.id }).from(midtransPayoutEmails).where(eq(midtransPayoutEmails.payoutId, payoutId)))[0]?.id;
        const [existing] = await tx.select({ id: journalEntries.id, entryNo: journalEntries.entryNo }).from(journalEntries).where(eq(journalEntries.entryNo, `JU-202610-${plan.journalSeq + 1}`));
        if (existing) {
          const [approveEmailId, expiredEmailId, rejectEmailId] = [await find(plan.approvePayoutId), await find(plan.expiredPayoutId), await find(plan.rejectPayoutId)];
          if (!approveEmailId || !expiredEmailId || !rejectEmailId) throw new Error("half-seeded e2e payouts");
          return { ...ids(plan), approveEmailId, expiredEmailId, rejectEmailId, manualJournalNo: existing.entryNo, manualJournalId: existing.id };
        }
        const journal = async (seq: number, debit: string, credit: string, amount: number) => {
          const entryNo = `JU-202610-${seq}`;
          const [entry] = await tx
            .insert(journalEntries)
            .values({ entryNo, entryDate: plan.fundedOn, kind: "manual", description: `E2E payout ${plan.tag} ${seq}`, postedByStaffUserId: staff.id })
            .returning({ id: journalEntries.id });
          if (!entry) throw new Error("failed to seed an e2e journal");
          await tx.insert(journalLines).values([
            { entryId: entry.id, lineNo: 1, accountCode: debit, debit: amount, credit: 0 },
            { entryId: entry.id, lineNo: 2, accountCode: credit, debit: 0, credit: amount },
          ]);
          return { id: entry.id, entryNo };
        };
        await journal(plan.journalSeq, "1-1301", "4-1101", 100_000);
        const manual = await journal(plan.journalSeq + 1, "1-1201", "4-1101", 98_000);
        const email = async (payoutId: string, extra: Partial<typeof midtransPayoutEmails.$inferInsert>) => {
          const [row] = await tx
            .insert(midtransPayoutEmails)
            .values({
              ingestRoute: "email_worker",
              rawSha256: randomBytes(32).toString("hex"),
              rawMime: Buffer.from("Subject: Payout Request\r\n\r\nsynthetic e2e\r\n"),
              emailDate: new Date(`${plan.emailOn}T09:00:00+07:00`),
              dkimDomain: "reporting.mp.midtrans.com",
              dkimSelector: "fake2026",
              status: "pending",
              payoutId,
              grossSen: 15_000_000,
              mdrSen: 300_000,
              transactionFeeSen: 0,
              refundSen: 0,
              transferFeeSen: 0,
              netSen: 14_700_000,
              destBankName: settings.bankName,
              destAccountName: settings.accountName,
              destBranch: "KCP Contoh E2E",
              destAccountLast4: settings.accountLast4,
              ...extra,
            })
            .returning({ id: midtransPayoutEmails.id });
          if (!row) throw new Error("failed to seed an e2e payout email");
          return row.id;
        };
        const approveEmailId = await email(plan.approvePayoutId, {});
        const expiredEmailId = await email(plan.expiredPayoutId, { status: "needs_review", reviewReason: "dkim_expired", dkimExpired: true });
        const rejectEmailId = await email(plan.rejectPayoutId, { status: "needs_review", reviewReason: "dkim_expired", dkimExpired: true });
        return { ...ids(plan), approveEmailId, expiredEmailId, rejectEmailId, manualJournalNo: manual.entryNo, manualJournalId: manual.id };
      }),
    );
  }
  return seeds;
}
