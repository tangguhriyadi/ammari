import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { tiktokPayoutDestinations } from "@ammari/db/schema";
import { isPostgresConstraintViolation } from "@ammari/commerce/errors";
import { ActionError } from "@/lib/errors";
import { defaultDb, writeAuditLog, type Database } from "@/lib/db";
import { mapPaidFromWriteError } from "./db-errors";

// "Dicairkan ke rekening pribadi pemilik" on a TikTok payout (docs/plans/books-from-october.md
// §3.2, §7.1, Q-2): the payout posts to Prive instead of Bank Ammari (rule tiktok_payout v2, packages/accounting).
// Callers check accounting.manage (§8). The database decides atomically: at most one active row per
// payout (partial unique index), only the removal stamp may change, and adding or removing is
// refused once the payout's month is closed (tiktok_payout_destinations_guard).

export const PAYOUT_DESTINATION_MESSAGES = {
  notFound: "Pencairan tidak ditemukan.",
  alreadySet: "Pencairan ini sudah ditandai ke rekening pribadi pemilik.",
  notSet: "Tanda rekening pribadi pada pencairan ini sudah dibatalkan.",
  monthClosed: "Bulan pencairan ini sudah ditutup, jadi tujuannya tidak bisa diubah.",
} as const;

function mapError(error: unknown): never {
  if (isPostgresConstraintViolation(error, "23505", ["tiktok_payout_destinations_active_payment_id_key"])) {
    throw new ActionError(PAYOUT_DESTINATION_MESSAGES.alreadySet);
  }
  // Postgres truncates the generated FK name to 63 characters.
  if (isPostgresConstraintViolation(error, "23503", ["tiktok_payout_destinations_payment_id_tiktok_payouts_payment_id"])) {
    throw new ActionError(PAYOUT_DESTINATION_MESSAGES.notFound);
  }
  if (isPostgresConstraintViolation(error, "23514", ["tiktok_payout_destinations_append_only"])) {
    throw new ActionError(PAYOUT_DESTINATION_MESSAGES.notSet);
  }
  mapPaidFromWriteError(error, { monthClosedMessage: PAYOUT_DESTINATION_MESSAGES.monthClosed });
}

export async function markPayoutToOwner(paymentId: string, actorStaffUserId: string, db: Database = defaultDb): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(tiktokPayoutDestinations)
        .values({ paymentId, destination: "owner_personal", setByStaffUserId: actorStaffUserId })
        .returning();
      if (!row) throw new Error("failed to insert TikTok payout destination");
      await writeAuditLog(tx, { actorStaffUserId, action: "set_owner_destination", entityType: "tiktok_payout", entityId: paymentId, after: row });
    });
  } catch (error) {
    mapError(error);
  }
}

export async function unmarkPayoutToOwner(paymentId: string, actorStaffUserId: string, db: Database = defaultDb): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .update(tiktokPayoutDestinations)
        .set({ removedAt: new Date(), removedByStaffUserId: actorStaffUserId })
        .where(and(eq(tiktokPayoutDestinations.paymentId, paymentId), isNull(tiktokPayoutDestinations.removedAt)))
        .returning();
      if (!row) throw new ActionError(PAYOUT_DESTINATION_MESSAGES.notSet);
      await writeAuditLog(tx, { actorStaffUserId, action: "remove_owner_destination", entityType: "tiktok_payout", entityId: paymentId, after: row });
    });
  } catch (error) {
    mapError(error);
  }
}
