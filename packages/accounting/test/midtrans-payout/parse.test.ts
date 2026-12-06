import { describe, expect, test } from "vitest";
import { parseMidtransPayoutEmail, type MidtransPayoutFields } from "../../src/midtrans-payout/parse";
import { buildPayoutHtml, buildPayoutText, DEFAULT_DESTINATION, DEFAULT_SUMMARY, FAKE_FULL_ACCOUNT_NUMBER, FAKE_PAYOUT_ID, MASKED_DESTINATION, type Row } from "./fixtures";

// §5 of docs/plans/midtrans-payout-email.md: the strict parser. A pure function from the authenticated
// message's HTML (or, without HTML, its text) to the payout fields or a list of problem codes. The codes
// never carry a value.

const EXPECTED: MidtransPayoutFields = {
  payoutId: FAKE_PAYOUT_ID,
  grossSen: 23_900_000,
  mdrSen: 444_000,
  transactionFeeSen: 0,
  refundSen: 0,
  transferFeeSen: 0,
  netSen: 23_456_000,
  destBankName: "BCA",
  destAccountName: "Toko Contoh Sejahtera",
  // The real layout: "Branch Name" present with an empty value.
  destBranch: null,
  destAccountLast4: "5678",
};

const SUMMARY_KEYS = ["gross", "mdr", "transaction_fee", "refund", "transfer_fee", "net"] as const;

function withSummary(edit: (rows: Row[]) => Row[]): readonly Row[] {
  return edit([...DEFAULT_SUMMARY]);
}

function setValue(rows: readonly Row[], label: string, value: string): Row[] {
  return rows.map(([l, v]) => (l === label ? [l, value] : [l, v]));
}

function problemsOf(html: string): string[] {
  const result = parseMidtransPayoutEmail({ html });
  if (result.ok) throw new Error("expected the parse to fail");
  return result.problems;
}

describe("parseMidtransPayoutEmail: the real layout", () => {
  test("HTML part: every field, amounts in sen, deductions as magnitudes, last 4 digits only", () => {
    expect(parseMidtransPayoutEmail({ html: buildPayoutHtml(), text: "ignored when there is HTML" })).toEqual({ ok: true, fields: EXPECTED });
  });

  test("text/plain is the fallback only when there is no HTML part", () => {
    expect(parseMidtransPayoutEmail({ text: buildPayoutText() })).toEqual({ ok: true, fields: EXPECTED });
    expect(parseMidtransPayoutEmail({ html: buildPayoutHtml({ summary: [] }), text: buildPayoutText() }).ok).toBe(false);
  });

  test("labels match case-insensitively after whitespace collapse", () => {
    const summary = DEFAULT_SUMMARY.map(([label, value]): Row => [`  ${label.toUpperCase().replaceAll(" ", "   ")} `, value]);
    expect(parseMidtransPayoutEmail({ html: buildPayoutHtml({ summary }) })).toEqual({ ok: true, fields: EXPECTED });
  });

  test("nothing in a comment or <style> block is read", () => {
    // The fixture's <style> and comment each hide a summary row; the parse above would fail with
    // duplicate:refund / duplicate:mdr if they were read.
    expect(buildPayoutHtml()).toContain("<!-- <table><tr><td>MDR</td>");
  });

  test("no body at all", () => {
    const result = parseMidtransPayoutEmail({});
    expect(result).toEqual({ ok: false, problems: ["no_body"], payoutId: null });
  });
});

describe("parseMidtransPayoutEmail: summary table", () => {
  test.each(SUMMARY_KEYS.map((key, index) => [key, index] as const))("missing %s", (key, index) => {
    expect(problemsOf(buildPayoutHtml({ summary: withSummary((rows) => rows.filter((_, i) => i !== index)) }))).toEqual([`missing:${key}`]);
  });

  test.each(SUMMARY_KEYS.map((key, index) => [key, index] as const))("duplicated %s", (key, index) => {
    const summary = withSummary((rows) => [...rows, rows[index]!]);
    expect(problemsOf(buildPayoutHtml({ summary }))).toEqual([`duplicate:${key}`]);
  });

  test("an extra row in the table", () => {
    const summary = withSummary((rows) => [...rows.slice(0, 5), ["Adjustment", "Rp 0,00"], rows[5]!]);
    expect(problemsOf(buildPayoutHtml({ summary }))).toEqual(["extra_summary_row"]);
  });

  test("an extra row with a negative amount", () => {
    const summary = withSummary((rows) => [...rows, ["Chargeback", "-Rp 1.000,00"]]);
    expect(problemsOf(buildPayoutHtml({ summary }))).toEqual(["extra_summary_row"]);
  });

  test("every problem is listed, codes only", () => {
    const summary = withSummary((rows) => [rows[0]!, rows[0]!, ...rows.slice(2, 5), ["Bonus", "Rp 5,00"]]);
    expect(problemsOf(buildPayoutHtml({ summary }))).toEqual(["duplicate:gross", "missing:mdr", "missing:net", "extra_summary_row"]);
  });
});

describe("parseMidtransPayoutEmail: amounts", () => {
  test("Rp 1.234,50 keeps its sen (stored ×100, never a float)", () => {
    const summary = setValue(setValue(DEFAULT_SUMMARY, "MDR", "-Rp 1.234,50"), "Net (Rounded) Payout Amount", "Rp 237.765,00");
    const result = parseMidtransPayoutEmail({ html: buildPayoutHtml({ summary }) });
    expect(result).toEqual({ ok: true, fields: { ...EXPECTED, mdrSen: 123_450, netSen: 23_776_500 } });
  });

  test("large amounts with several thousands separators", () => {
    const summary = setValue(DEFAULT_SUMMARY, "Gross payout amount", "Rp 12.345.678.901,99");
    const result = parseMidtransPayoutEmail({ html: buildPayoutHtml({ summary }) });
    expect(result.ok && result.fields.grossSen).toBe(1_234_567_890_199);
  });

  test("an unsigned deduction is stored as is", () => {
    const summary = setValue(DEFAULT_SUMMARY, "MDR", "Rp 4.440,00");
    const result = parseMidtransPayoutEmail({ html: buildPayoutHtml({ summary }) });
    expect(result.ok && result.fields.mdrSen).toBe(444_000);
  });

  test("a minus sign is allowed on every deduction", () => {
    let summary: readonly Row[] = DEFAULT_SUMMARY;
    for (const label of ["Transaction fee", "Refund", "Transfer fee"]) summary = setValue(summary, label, "-Rp 1,00");
    const result = parseMidtransPayoutEmail({ html: buildPayoutHtml({ summary }) });
    expect(result.ok && [result.fields.transactionFeeSen, result.fields.refundSen, result.fields.transferFeeSen]).toEqual([100, 100, 100]);
  });

  test("negative gross", () => {
    expect(problemsOf(buildPayoutHtml({ summary: setValue(DEFAULT_SUMMARY, "Gross payout amount", "-Rp 239.000,00") }))).toEqual(["negative:gross"]);
  });

  test("negative net", () => {
    expect(problemsOf(buildPayoutHtml({ summary: setValue(DEFAULT_SUMMARY, "Net (Rounded) Payout Amount", "-Rp 1,00") }))).toEqual(["negative:net"]);
  });

  test("net must be above zero", () => {
    expect(problemsOf(buildPayoutHtml({ summary: setValue(DEFAULT_SUMMARY, "Net (Rounded) Payout Amount", "Rp 0,00") }))).toEqual(["net_not_positive"]);
  });

  test.each([
    ["no decimals", "Rp 4.440"],
    ["dot as decimal separator", "Rp 4,440.00"],
    ["one decimal", "Rp 4.440,0"],
    ["bad grouping", "Rp 44.40,00"],
    ["leading zero group", "Rp 0.440,00"],
    ["no Rp", "4.440,00"],
    ["IDR instead of Rp", "IDR 4.440,00"],
    ["unicode minus", "−Rp 4.440,00"],
    ["trailing text", "Rp 4.440,00 (estimasi)"],
    ["empty", ""],
  ])("bad amount: %s", (_name, value) => {
    expect(problemsOf(buildPayoutHtml({ summary: setValue(DEFAULT_SUMMARY, "MDR", value) }))).toEqual(["bad_amount:mdr"]);
  });

  test("an amount beyond a safe integer is refused, never rounded", () => {
    const summary = setValue(DEFAULT_SUMMARY, "Gross payout amount", "Rp 999.999.999.999.999.999,00");
    expect(problemsOf(buildPayoutHtml({ summary }))).toEqual(["bad_amount:gross"]);
  });
});

describe("parseMidtransPayoutEmail: payout id", () => {
  test("missing sentence", () => {
    const html = buildPayoutHtml().replace(/<p>Your payout[\s\S]*?<\/p>/, "<p>Your payout was sent.</p>");
    expect(parseMidtransPayoutEmail({ html })).toEqual({ ok: false, problems: ["missing:payout_id"], payoutId: null });
  });

  test("the sentence twice", () => {
    expect(parseMidtransPayoutEmail({ html: buildPayoutHtml({ sentenceCount: 2 }) })).toEqual({ ok: false, problems: ["duplicate:payout_id"], payoutId: null });
  });

  test.each([["P12345"], ["P123456789012345678901"], ["X123456789"], ["P1234567a9"]])("bad payout id %s", (payoutId) => {
    expect(parseMidtransPayoutEmail({ html: buildPayoutHtml({ payoutId }) })).toEqual({ ok: false, problems: ["bad_payout_id"], payoutId: null });
  });

  test("a clean payout id is returned with the problems, so the row can still hold it", () => {
    const summary = DEFAULT_SUMMARY.slice(1);
    expect(parseMidtransPayoutEmail({ html: buildPayoutHtml({ summary }) })).toEqual({ ok: false, problems: ["missing:gross"], payoutId: FAKE_PAYOUT_ID });
  });
});

describe("parseMidtransPayoutEmail: destination account", () => {
  test.each([
    ["account_number", "Account Number"],
    ["account_name", "Account Name"],
    ["bank_name", "Bank Name"],
    ["branch", "Branch Name"],
  ])("missing %s", (code, label) => {
    const destination = DEFAULT_DESTINATION.filter(([l]) => l !== label);
    expect(problemsOf(buildPayoutHtml({ destination }))).toEqual([`missing:${code}`]);
  });

  test("duplicated destination row", () => {
    const destination = [...DEFAULT_DESTINATION, ["Bank Name", "BNI"] as Row];
    expect(problemsOf(buildPayoutHtml({ destination }))).toEqual(["duplicate:bank_name"]);
  });

  test("an empty value is still missing for a required destination line", () => {
    const destination = setValue(DEFAULT_DESTINATION, "Bank Name", "   ");
    expect(problemsOf(buildPayoutHtml({ destination }))).toEqual(["missing:bank_name"]);
  });

  test("Branch Name present with an empty value is ok, stored as null (HTML and text)", () => {
    for (const branch of ["", "   "]) {
      const destination = setValue(DEFAULT_DESTINATION, "Branch Name", branch);
      for (const result of [parseMidtransPayoutEmail({ html: buildPayoutHtml({ destination }) }), parseMidtransPayoutEmail({ text: buildPayoutText({ destination }) })]) {
        expect(result).toEqual({ ok: true, fields: EXPECTED });
      }
    }
  });

  test("Branch Name as a lone cell (its value cell left out) is an empty branch, ok", () => {
    const html = buildPayoutHtml().replace(/<td style="padding:4px">Branch Name<\/td>\s*<td[^>]*><\/td>/, '<td style="padding:4px">Branch Name</td>');
    expect(html).not.toMatch(/Branch Name<\/td>\s*<td/);
    expect(parseMidtransPayoutEmail({ html })).toEqual({ ok: true, fields: EXPECTED });
  });

  test("the Branch Name label missing altogether is still a problem", () => {
    const destination = DEFAULT_DESTINATION.filter(([label]) => label !== "Branch Name");
    expect(parseMidtransPayoutEmail({ html: buildPayoutHtml({ destination }) })).toEqual({ ok: false, problems: ["missing:branch"], payoutId: FAKE_PAYOUT_ID });
  });

  test("Branch Name twice (even both empty) is a duplicate", () => {
    const destination = [...DEFAULT_DESTINATION, ["Branch Name", ""] as Row];
    expect(problemsOf(buildPayoutHtml({ destination }))).toEqual(["duplicate:branch"]);
  });

  test("a filled branch is kept, whitespace collapsed (the older layout, masked number)", () => {
    const result = parseMidtransPayoutEmail({ html: buildPayoutHtml({ destination: setValue(MASKED_DESTINATION, "Branch", "  KCP   Contoh Raya ") }) });
    expect(result).toEqual({ ok: true, fields: { ...EXPECTED, destBranch: "KCP Contoh Raya" } });
  });

  test("an account number shown in full: only its last 4 digits are returned, never the number", () => {
    for (const result of [parseMidtransPayoutEmail({ html: buildPayoutHtml() }), parseMidtransPayoutEmail({ text: buildPayoutText() })]) {
      expect(result.ok && result.fields.destAccountLast4).toBe("5678");
      expect(JSON.stringify(result)).not.toContain(FAKE_FULL_ACCOUNT_NUMBER);
      expect(JSON.stringify(result)).not.toContain(FAKE_FULL_ACCOUNT_NUMBER.slice(0, -4));
    }
  });

  test.each([["7319 0244 6567 8"], ["7319-0244-65678"], ["731902 - 4465678"], ["123456"]])("full numbers with spaces/dashes: %s", (number) => {
    const result = parseMidtransPayoutEmail({ html: buildPayoutHtml({ destination: setValue(DEFAULT_DESTINATION, "Account Number", number) }) });
    expect(result.ok && result.fields.destAccountLast4).toBe(number.replace(/[ -]/g, "").slice(-4));
  });

  test("a bad account number never puts the number in the result", () => {
    const destination = setValue(DEFAULT_DESTINATION, "Account Number", "12345");
    const result = parseMidtransPayoutEmail({ html: buildPayoutHtml({ destination }) });
    expect(result).toEqual({ ok: false, problems: ["bad_account_number"], payoutId: FAKE_PAYOUT_ID });
  });

  test.each([["xxxxxx5678"], ["XXXX-5678"], ["•••• 5678"], ["123*****5678"], ["******5678"]])("masked forms: %s", (number) => {
    const result = parseMidtransPayoutEmail({ html: buildPayoutHtml({ destination: setValue(DEFAULT_DESTINATION, "Account Number", number) }) });
    expect(result.ok && result.fields.destAccountLast4).toBe("5678");
  });

  test.each([["12345"], ["1".repeat(31)], ["1234--"], ["-12345678"], ["1234 5678 (BCA)"]])("full number not shaped like an account number: %s", (number) => {
    expect(problemsOf(buildPayoutHtml({ destination: setValue(DEFAULT_DESTINATION, "Account Number", number) }))).toEqual(["bad_account_number"]);
  });

  test.each([["******567"], ["******"], ["****5678 (BCA)"]])("masked but not ending in 4 digits: %s", (number) => {
    expect(problemsOf(buildPayoutHtml({ destination: setValue(DEFAULT_DESTINATION, "Account Number", number) }))).toEqual(["bad_account_number"]);
  });

  test("over-long names are a problem (the column holds 200)", () => {
    const destination = setValue(DEFAULT_DESTINATION, "Account Name", "A".repeat(201));
    expect(problemsOf(buildPayoutHtml({ destination }))).toEqual(["too_long:account_name"]);
  });
});

describe("parseMidtransPayoutEmail: review hardening", () => {
  test("uppercase <STYLE>/<SCRIPT> contents are not read", () => {
    const html = buildPayoutHtml().replace("<body>", "<body><STYLE>td{}</STYLE><SCRIPT>var x = '<tr><td>MDR</td><td>Rp 1,00</td></tr>';</SCRIPT>");
    expect(parseMidtransPayoutEmail({ html })).toEqual({ ok: true, fields: EXPECTED });
  });

  test("control characters (NUL included) never reach a stored field", () => {
    const destination = setValue(setValue(DEFAULT_DESTINATION, "Branch Name", "KCP\u0000Contoh Raya"), "Bank Name", "BCA\u0001");
    const html = parseMidtransPayoutEmail({ html: buildPayoutHtml({ destination }) });
    const text = parseMidtransPayoutEmail({ text: buildPayoutText({ destination }) });
    for (const result of [html, text]) {
      expect(result.ok && [result.fields.destBranch, result.fields.destBankName]).toEqual(["KCP Contoh Raya", "BCA"]);
    }
  });

  test("a stray '<a<a<a…' run parses in bounded time", () => {
    const html = buildPayoutHtml().replace("<body>", `<body>${"<a".repeat(40_000)}`);
    const started = performance.now();
    parseMidtransPayoutEmail({ html });
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
