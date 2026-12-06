import { getStaffSession } from "@/lib/auth/staff-session";
import { readMidtransPayoutRawEmail } from "@/lib/accounting/midtrans-payout-raw";

// "Unduh email asli (.eml)" (docs/plans/midtrans-payout-email.md §8): the stored email, the bukti of its journal.
// accounting.view + accounting.manage, checked here before anything is read. Always an attachment (never rendered),
// never cached, every download audited.

const NO_STORE = "private, no-store, max-age=0";

function plain(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": NO_STORE, "X-Content-Type-Options": "nosniff" } });
}

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await getStaffSession();
  if (!session) return plain(401, "Unauthorized");
  if (!["accounting.view", "accounting.manage"].every((key) => (session.permissionKeys as readonly string[]).includes(key))) return plain(403, "Forbidden");

  const { id } = await ctx.params;
  const email = await readMidtransPayoutRawEmail(id, session.staffUser.id);
  if (!email) return plain(404, "Not found");
  return new Response(new Uint8Array(email.raw), {
    status: 200,
    headers: {
      "Content-Type": "message/rfc822",
      "Content-Length": String(email.raw.length),
      "Content-Disposition": `attachment; filename="${email.fileName}"`,
      "Cache-Control": NO_STORE,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
