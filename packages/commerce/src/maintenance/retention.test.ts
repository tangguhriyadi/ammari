import { randomBytes, randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { withRollback, type TestDatabase } from "@ammari/db/test-utils";
import { insertCustomer, insertOrder, insertProductVariant } from "@ammari/db/test-fixtures";
import { analyticsEvents, analyticsOrderAttribution, cartItems, carts, claimRateLimits, customerLoginLinks, midtransPayoutEmails, midtransPayoutRejections, orderAccessTokens, paymentNotifications, shippingRateCache, shippingWebhookEvents, tiktokWebhookEvents } from "@ammari/db/schema";
import { purgeMidtransPayoutRawEmails, runRetention } from "./retention";

// docs/plans/cart-checkout.md §11, session 12: each rule deletes exactly the rows past their
// retention and keeps the ones just inside it.

const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms);

async function ids<T extends { id: string }>(rows: Promise<T[]>): Promise<string[]> {
  return (await rows).map((row) => row.id);
}

async function remaining(db: TestDatabase, table: typeof paymentNotifications | typeof claimRateLimits | typeof shippingRateCache | typeof carts | typeof orderAccessTokens | typeof customerLoginLinks | typeof shippingWebhookEvents | typeof tiktokWebhookEvents, wanted: string[]) {
  return (await db.select({ id: table.id }).from(table).where(inArray(table.id, wanted))).map((row) => row.id).sort();
}

describe("runRetention", () => {
  test("deletes exactly what is past retention, keeps what is inside it", async () => {
    await withRollback(async (tx) => {
      const [oldNotification, newNotification] = await ids(
        tx
          .insert(paymentNotifications)
          .values([
            { providerOrderId: "OLD", signatureValid: true, payload: {}, receivedAt: ago(370 * DAY) },
            { providerOrderId: "NEW", signatureValid: false, payload: {}, receivedAt: ago(300 * DAY) },
          ])
          .returning({ id: paymentNotifications.id }),
      );

      // Per-IP rows, the 0.0.0.0 provider budgets and the per-cart quote rows all go after a day.
      const limitRows = await ids(
        tx
          .insert(claimRateLimits)
          .values([
            { ip: "203.0.113.7", action: "cart_write", createdAt: ago(DAY + 60_000) },
            { ip: "0.0.0.0", action: "shipping_rates", createdAt: ago(DAY + 60_000) },
            { ip: "0.0.0.0", action: `shipping_quote_cart:${randomUUID()}`, createdAt: ago(2 * DAY) },
            { ip: "0.0.0.0", action: "payment_notification_unverified", createdAt: ago(3 * DAY) },
            { ip: "203.0.113.7", action: "cart_write", createdAt: ago(DAY - 60_000) },
            { ip: "0.0.0.0", action: "shipping_maps", createdAt: ago(23 * 60 * 60 * 1000) },
          ])
          .returning({ id: claimRateLimits.id }),
      );

      const [oldRate, freshRate] = await ids(
        tx
          .insert(shippingRateCache)
          .values([
            { originId: "ORIGIN", destinationId: `D-${randomUUID()}`, weightGrams: 900, servicesKey: "k", result: [], fetchedAt: ago(8 * DAY) },
            { originId: "ORIGIN", destinationId: `D-${randomUUID()}`, weightGrams: 900, servicesKey: "k", result: [], fetchedAt: ago(6 * DAY) },
          ])
          .returning({ id: shippingRateCache.id }),
      );

      const { variant } = await insertProductVariant(tx);
      const token = () => randomBytes(32).toString("hex");
      const [oldCustomer, youngCustomer] = [await insertCustomer(tx), await insertCustomer(tx)];
      const cartRows = await ids(
        tx
          .insert(carts)
          .values([
            { tokenHash: token(), lastActivityAt: ago(31 * DAY) },
            { tokenHash: token(), lastActivityAt: ago(29 * DAY) },
            { customerId: oldCustomer.id, lastActivityAt: ago(181 * DAY) },
            { customerId: youngCustomer.id, lastActivityAt: ago(100 * DAY) },
          ])
          .returning({ id: carts.id }),
      );
      await tx.insert(cartItems).values(cartRows.map((cartId) => ({ cartId, sku: variant.sku, qty: 1 })));

      const order = await insertOrder(tx);
      const [oldToken, youngToken] = await ids(
        tx
          .insert(orderAccessTokens)
          .values([
            { orderId: order.id, tokenHash: token(), createdAt: ago(151 * DAY), expiresAt: ago(31 * DAY) },
            { orderId: order.id, tokenHash: token(), createdAt: ago(149 * DAY), expiresAt: ago(29 * DAY) },
          ])
          .returning({ id: orderAccessTokens.id }),
      );

      // Login links: 30 days after expiry (a used one too); the young one stays.
      const [oldLink, oldUsedLink, youngLink] = await ids(
        tx
          .insert(customerLoginLinks)
          .values([
            { customerId: oldCustomer.id, email: oldCustomer.email!, tokenHash: token(), createdAt: ago(32 * DAY), expiresAt: ago(31 * DAY), supersededAt: ago(31 * DAY) },
            { customerId: oldCustomer.id, email: oldCustomer.email!, tokenHash: token(), createdAt: ago(32 * DAY), expiresAt: ago(31 * DAY), consumedAt: ago(32 * DAY) },
            { customerId: youngCustomer.id, email: youngCustomer.email!, tokenHash: token(), createdAt: ago(30 * DAY), expiresAt: ago(29 * DAY) },
          ])
          .returning({ id: customerLoginLinks.id }),
      );

      // Courier webhook log (K3): 12 months.
      const [oldWebhook, newWebhook] = await ids(
        tx
          .insert(shippingWebhookEvents)
          .values([
            { event: "order.status", providerOrderId: "OLDWEBHOOK", payload: { order_id: "OLDWEBHOOK" }, bodyBytes: 26, receivedAt: ago(370 * DAY) },
            { event: "order.status", providerOrderId: "NEWWEBHOOK", rawText: "odd", bodyBytes: 3, receivedAt: ago(300 * DAY) },
          ])
          .returning({ id: shippingWebhookEvents.id }),
      );

      // TikTok webhook inbox (tiktok-shop-integration.md §3.2, T3): 12 months, whatever the status.
      const tiktokRows = await ids(
        tx
          .insert(tiktokWebhookEvents)
          .values([
            { ttsNotificationId: `ret-old-${randomUUID()}`, type: 1, shopId: "S", status: "pending", receivedAt: ago(370 * DAY) },
            { ttsNotificationId: `ret-oldp-${randomUUID()}`, type: 6, shopId: "S", status: "processed", receivedAt: ago(366 * DAY) },
            { ttsNotificationId: `ret-new-${randomUUID()}`, type: 1, shopId: "S", status: "pending", receivedAt: ago(360 * DAY) },
            { ttsNotificationId: `ret-now-${randomUUID()}`, type: 3, shopId: "S", status: "ignored", receivedAt: ago(DAY) },
          ])
          .returning({ id: tiktokWebhookEvents.id }),
      );

      const summary = await runRetention(tx);
      expect(summary.failed).toEqual([]);
      expect(summary.truncated).toEqual([]);
      expect(summary.deleted).toMatchObject({
        payment_notifications: expect.any(Number),
        claim_rate_limits: expect.any(Number),
        guest_carts: expect.any(Number),
      });

      expect(await remaining(tx, paymentNotifications, [oldNotification!, newNotification!])).toEqual([newNotification]);
      expect(await remaining(tx, claimRateLimits, limitRows)).toEqual(limitRows.slice(4).sort());
      expect(await remaining(tx, shippingRateCache, [oldRate!, freshRate!])).toEqual([freshRate]);
      expect(await remaining(tx, carts, cartRows)).toEqual([cartRows[1]!, cartRows[3]!].sort());
      // Lines go with their cart.
      expect((await tx.select({ cartId: cartItems.cartId }).from(cartItems).where(inArray(cartItems.cartId, cartRows))).map((row) => row.cartId).sort()).toEqual(
        [cartRows[1]!, cartRows[3]!].sort(),
      );
      expect(await remaining(tx, orderAccessTokens, [oldToken!, youngToken!])).toEqual([youngToken]);
      expect(await remaining(tx, customerLoginLinks, [oldLink!, oldUsedLink!, youngLink!])).toEqual([youngLink]);
      expect(await remaining(tx, shippingWebhookEvents, [oldWebhook!, newWebhook!])).toEqual([newWebhook]);
      expect(await remaining(tx, tiktokWebhookEvents, tiktokRows)).toEqual(tiktokRows.slice(2).sort());

      // A second run has nothing of these left to delete.
      await runRetention(tx);
      expect(await remaining(tx, carts, cartRows)).toHaveLength(2);
    });
  });

  test("Midtrans payout emails: raw email nulled after 90 days only for rejected and duplicate rows (§9.3)", async () => {
    await withRollback(async (tx) => {
      const authenticated = { emailDate: ago(100 * DAY), dkimDomain: "reporting.mp.midtrans.com", dkimSelector: "s1" };
      const parsed = (payoutId: string) => ({
        payoutId,
        grossSen: 23_900_000,
        mdrSen: 444_000,
        transactionFeeSen: 0,
        refundSen: 0,
        transferFeeSen: 0,
        netSen: 23_456_000,
        destBankName: "BCA",
        destAccountName: "Contoh Nama",
        destBranch: "Bandung",
        destAccountLast4: "1234",
      });
      const payoutId = () => `P${String(Date.now()).slice(-9)}${Math.floor(Math.random() * 1_000)}`;
      const insert = async (values: Partial<typeof midtransPayoutEmails.$inferInsert>) => {
        const [row] = await tx
          .insert(midtransPayoutEmails)
          .values({ ingestRoute: "email_worker", rawSha256: randomBytes(32).toString("hex"), rawMime: Buffer.from("synthetic"), status: "rejected", ...values })
          .returning({ id: midtransPayoutEmails.id });
        return row!.id;
      };
      const live = payoutId();
      const stillRejected = payoutId();
      await tx.insert(midtransPayoutRejections).values({ payoutId: stillRejected, reason: "Bukan payout kita" });
      const purged = [
        await insert({ status: "rejected", rejectReason: "from_mismatch", receivedAt: ago(91 * DAY), ...authenticated }),
        await insert({ status: "duplicate", rejectReason: "owner_rejected", receivedAt: ago(91 * DAY), ...authenticated, ...parsed(payoutId()) }),
      ];
      const kept = [
        // Inside the 90 days.
        await insert({ status: "rejected", rejectReason: "from_mismatch", receivedAt: ago(89 * DAY), ...authenticated }),
        await insert({ status: "duplicate", rejectReason: "payout_duplicate", receivedAt: ago(89 * DAY), ...authenticated, ...parsed(payoutId()) }),
        // A copy of a payout id that is still rejected: "Batalkan tolakan" may restore it.
        await insert({ status: "duplicate", rejectReason: "owner_rejected", receivedAt: ago(91 * DAY), ...authenticated, ...parsed(stillRejected) }),
        // Old, but the bukti of a journal or a coverage, or still waiting for review: never purged.
        await insert({ status: "pending", receivedAt: ago(200 * DAY), ...authenticated, ...parsed(live) }),
        await insert({ status: "manual", receivedAt: ago(200 * DAY), ...authenticated, ...parsed(payoutId()) }),
        await insert({ status: "needs_review", reviewReason: "parse_failed", parseProblems: ["missing:mdr"], receivedAt: ago(200 * DAY), ...authenticated, payoutId: payoutId() }),
      ];
      // Junk stored already purged at receipt (§9.3): untouched, raw_purged_at keeps its receipt time.
      const junkPurgedAt = ago(120 * DAY);
      const junk = await insert({ status: "rejected", rejectReason: "dkim_missing", receivedAt: junkPurgedAt, rawMime: null, rawPurgedAt: junkPurgedAt });

      expect((await purgeMidtransPayoutRawEmails(tx)).purged).toBeGreaterThanOrEqual(2);
      const rows = await tx
        .select({ id: midtransPayoutEmails.id, rawMime: midtransPayoutEmails.rawMime, rawPurgedAt: midtransPayoutEmails.rawPurgedAt, status: midtransPayoutEmails.status, rejectReason: midtransPayoutEmails.rejectReason })
        .from(midtransPayoutEmails)
        .where(inArray(midtransPayoutEmails.id, [...purged, ...kept, junk]));
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const id of purged) expect(byId.get(id)).toMatchObject({ rawMime: null, rawPurgedAt: expect.any(Date) });
      // The row and its codes stay.
      expect(byId.get(purged[1]!)).toMatchObject({ status: "duplicate", rejectReason: "owner_rejected" });
      for (const id of kept) expect(byId.get(id)).toMatchObject({ rawMime: Buffer.from("synthetic"), rawPurgedAt: null });
      expect(byId.get(junk)!.rawPurgedAt!.getTime()).toBe(junkPurgedAt.getTime());

      // Part of the daily run, reported apart from the deletes.
      const summary = await runRetention(tx);
      expect(summary.purged.midtrans_payout_raw_emails).toBe(0);
      expect(summary.failed).toEqual([]);
    });
  });

  test("visitor analytics: raw events and order attribution go after 90 days, newer rows stay (visitor-analytics §5.3)", async () => {
    await withRollback(async (tx) => {
      const key = () => randomBytes(16);
      const event = (occurredAt: Date) => ({
        occurredAt,
        day: "2026-01-01",
        visitorKey: key(),
        eventType: "page_view" as const,
        path: "/",
        source: "direct" as const,
        device: "mobile" as const,
        browser: "chrome" as const,
      });
      const eventRows = (
        await tx
          .insert(analyticsEvents)
          .values([event(ago(91 * DAY)), event(ago(90 * DAY + 60_000)), event(ago(90 * DAY - 60_000)), event(ago(DAY))])
          .returning({ id: analyticsEvents.id })
      ).map((row) => row.id);

      const [oldOrder, youngOrder] = [await insertOrder(tx), await insertOrder(tx)];
      const attributionRows = (
        await tx
          .insert(analyticsOrderAttribution)
          .values([
            { orderId: oldOrder.id, visitorKey: key(), day: "2026-01-01", placedAt: ago(91 * DAY) },
            { orderId: youngOrder.id, visitorKey: key(), day: "2026-01-01", placedAt: ago(89 * DAY) },
          ])
          .returning({ id: analyticsOrderAttribution.id })
      ).map((row) => row.id);

      const summary = await runRetention(tx);
      expect(summary.failed).toEqual([]);
      expect(summary.deleted.analytics_events).toBeGreaterThanOrEqual(2);
      expect(summary.deleted.analytics_order_attribution).toBeGreaterThanOrEqual(1);

      const eventsLeft = (await tx.select({ id: analyticsEvents.id }).from(analyticsEvents).where(inArray(analyticsEvents.id, eventRows))).map((row) => row.id).sort((a, b) => a - b);
      expect(eventsLeft).toEqual(eventRows.slice(2));
      const attributionLeft = (await tx.select({ id: analyticsOrderAttribution.id }).from(analyticsOrderAttribution).where(inArray(analyticsOrderAttribution.id, attributionRows))).map((row) => row.id);
      expect(attributionLeft).toEqual([attributionRows[1]]);
    });
  });

  test("batches: deletes everything over several statements, and says when it stopped early", async () => {
    await withRollback(async (tx) => {
      const rows = await ids(
        tx
          .insert(claimRateLimits)
          .values(Array.from({ length: 7 }, () => ({ ip: "198.51.100.9", action: "area_search", createdAt: ago(2 * DAY) })))
          .returning({ id: claimRateLimits.id }),
      );
      const stopped = await runRetention(tx, { batchSize: 2, maxBatches: 2 });
      expect(stopped.truncated).toContain("claim_rate_limits");
      expect(await remaining(tx, claimRateLimits, rows)).toHaveLength(3);
      await runRetention(tx, { batchSize: 2 });
      expect(await remaining(tx, claimRateLimits, rows)).toHaveLength(0);
    });
  });

  test("one table failing is logged by name and code; the others still run", async () => {
    await withRollback(async (tx) => {
      const [old] = await ids(
        tx.insert(shippingRateCache).values({ originId: "ORIGIN", destinationId: `D-${randomUUID()}`, weightGrams: 900, servicesKey: "k", result: [], fetchedAt: ago(8 * DAY) }).returning({ id: shippingRateCache.id }),
      );
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const original = tx.execute.bind(tx);
      let calls = 0;
      // The first statement (payment_notifications) fails; inside a transaction a failure aborts
      // it, so the failure is simulated before reaching the database.
      const failing = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop === "execute") {
            return (...args: Parameters<typeof original>) => {
              calls += 1;
              if (calls === 1) return Promise.reject(Object.assign(new Error("boom with a parameter value"), { code: "57014" }));
              return original(...args);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const summary = await runRetention(failing);
      expect(summary.failed).toEqual(["payment_notifications"]);
      expect(await remaining(tx, shippingRateCache, [old!])).toEqual([]);
      expect(errors).toHaveBeenCalledWith("[retention] delete failed; other tables still run", { rule: "payment_notifications", error: "Error", code: "57014" });
      expect(JSON.stringify(errors.mock.calls)).not.toContain("parameter value");
    });
  });
});
