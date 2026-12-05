// The strict parser of Midtrans' "Payout Request" email (docs/plans/midtrans-payout-email.md §5, D-28).
// A pure function from the authenticated message's bodies to the payout fields, or to problem codes. It reads
// the HTML part (the summary is a table) as a grid of rows and cells, and falls back to text/plain only when
// there is no HTML part. Nothing is guessed: a missing, duplicated or extra row, or an amount that is not
// exactly `[-]Rp 1.234,56`, is a problem, so a template change surfaces as *Perlu dicek* and nothing posts.
// Problem codes never carry a value (§9.2): no amount, name or account digit ever leaves this module except
// in the parsed fields.

export interface MidtransPayoutBodies {
  html?: string | undefined;
  text?: string | undefined;
}

/** All amounts in sen (rupiah × 100), deductions as non-negative magnitudes (§5.1). */
export interface MidtransPayoutFields {
  payoutId: string;
  grossSen: number;
  mdrSen: number;
  transactionFeeSen: number;
  refundSen: number;
  transferFeeSen: number;
  netSen: number;
  destBankName: string;
  destAccountName: string;
  destBranch: string;
  /** Only the last 4 digits of the masked account number; the masked string is not kept. */
  destAccountLast4: string;
}

export type MidtransPayoutParseResult =
  | { ok: true; fields: MidtransPayoutFields }
  /** `payoutId` is set when the payout id itself parsed cleanly, so the row can still hold it (one live row
   * per payout, coverage → manual) while the rest needs review. */
  | { ok: false; problems: string[]; payoutId: string | null };

/** The column limit of dest_bank_name / dest_account_name / dest_branch (migration 0071). */
const MAX_TEXT_LENGTH = 200;

const PAYOUT_ID = /^P\d{6,20}$/;
const PAYOUT_SENTENCE = /Your payout (\S+) has been processed successfully/gi;

// §5.1: `.` thousands, `,` decimals, exactly two decimals. A leading group is `0` alone or starts 1-9.
const AMOUNT = /^(-)?Rp\s?(0|[1-9]\d{0,2}(?:\.\d{3})*),(\d{2})$/;
/** A value that looks like a money amount at all: decides whether an unknown row belongs to the summary. */
const LOOKS_LIKE_AMOUNT = /^[-−]?\s*(?:Rp|IDR)\b/i;

const SUMMARY_LINES = [
  { key: "gross", label: "gross payout amount", deduction: false },
  { key: "mdr", label: "mdr", deduction: true },
  { key: "transaction_fee", label: "transaction fee", deduction: true },
  { key: "refund", label: "refund", deduction: true },
  { key: "transfer_fee", label: "transfer fee", deduction: true },
  { key: "net", label: "net (rounded) payout amount", deduction: false },
] as const;
type SummaryKey = (typeof SUMMARY_LINES)[number]["key"];

// The Destination Account labels. The plan names the four fields but not their exact wording, so a small,
// closed set of spellings is accepted per field (each still exactly once).
const DESTINATION_LINES = [
  { key: "account_number", labels: ["account number", "account no", "account no."] },
  { key: "account_name", labels: ["account name", "account holder", "account holder name"] },
  { key: "bank_name", labels: ["bank name", "bank"] },
  { key: "branch", labels: ["branch", "branch name"] },
] as const;
type DestinationKey = (typeof DESTINATION_LINES)[number]["key"];

const MASK_CHARACTERS = /[*xX•]/;
const ACCOUNT_NUMBER_CHARACTERS = /^[0-9*xX• -]+$/;

export function parseMidtransPayoutEmail(bodies: MidtransPayoutBodies): MidtransPayoutParseResult {
  const grid = bodies.html?.trim() ? htmlToGrid(bodies.html) : bodies.text?.trim() ? textToGrid(bodies.text) : null;
  if (!grid) return { ok: false, problems: ["no_body"], payoutId: null };

  const problems: string[] = [];

  // ---- payout id ----
  const ids = [...grid.text.matchAll(PAYOUT_SENTENCE)].map((match) => match[1] ?? "");
  let payoutId: string | null = null;
  if (ids.length === 0) problems.push("missing:payout_id");
  else if (ids.length > 1) problems.push("duplicate:payout_id");
  else if (!PAYOUT_ID.test(ids[0]!)) problems.push("bad_payout_id");
  else payoutId = ids[0]!;

  // ---- rows: summary lines, destination lines, extra money rows ----
  const summaryValues = new Map<SummaryKey, string[]>();
  const destinationValues = new Map<DestinationKey, string[]>();
  let extraSummaryRow = false;
  for (const row of grid.rows) {
    const pair = labelValueOf(row);
    if (!pair) continue;
    const label = normalizeLabel(pair.label);
    const summary = SUMMARY_LINES.find((line) => line.label === label);
    if (summary) {
      pushTo(summaryValues, summary.key, pair.value);
      continue;
    }
    const destination = DESTINATION_LINES.find((line) => (line.labels as readonly string[]).includes(label));
    if (destination) {
      pushTo(destinationValues, destination.key, pair.value);
      continue;
    }
    if (LOOKS_LIKE_AMOUNT.test(pair.value.trim())) extraSummaryRow = true;
  }

  const amounts = new Map<SummaryKey, number>();
  for (const line of SUMMARY_LINES) {
    const values = summaryValues.get(line.key) ?? [];
    if (values.length === 0) {
      problems.push(`missing:${line.key}`);
      continue;
    }
    if (values.length > 1) {
      problems.push(`duplicate:${line.key}`);
      continue;
    }
    const parsed = parseAmount(values[0]!);
    if (parsed === null) problems.push(`bad_amount:${line.key}`);
    else if (parsed.negative && !line.deduction) problems.push(`negative:${line.key}`);
    else amounts.set(line.key, parsed.sen);
  }
  if (extraSummaryRow) problems.push("extra_summary_row");
  if (amounts.get("net") === 0) problems.push("net_not_positive");

  const destination = new Map<DestinationKey, string>();
  for (const line of DESTINATION_LINES) {
    const values = (destinationValues.get(line.key) ?? []).filter((value) => value.trim() !== "");
    if (values.length === 0) problems.push(`missing:${line.key}`);
    else if (values.length > 1) problems.push(`duplicate:${line.key}`);
    else destination.set(line.key, values[0]!);
  }

  let last4: string | null = null;
  const accountNumber = destination.get("account_number");
  if (accountNumber !== undefined) {
    const number = accountNumber.trim();
    if (!ACCOUNT_NUMBER_CHARACTERS.test(number)) problems.push("bad_account_number");
    else if (!MASK_CHARACTERS.test(number)) problems.push("unmasked_account_number");
    else if (!/\d{4}$/.test(number)) problems.push("bad_account_number");
    else last4 = number.slice(-4);
  }
  const accountName = collapse(destination.get("account_name") ?? "");
  const bankName = (destination.get("bank_name") ?? "").trim();
  const branch = (destination.get("branch") ?? "").trim();
  for (const [key, value] of [
    ["account_name", accountName],
    ["bank_name", bankName],
    ["branch", branch],
  ] as const) {
    if (value.length > MAX_TEXT_LENGTH) problems.push(`too_long:${key}`);
  }

  if (problems.length > 0 || payoutId === null || last4 === null) {
    return { ok: false, problems: problems.length > 0 ? problems : ["incomplete"], payoutId };
  }
  return {
    ok: true,
    fields: {
      payoutId,
      grossSen: amounts.get("gross")!,
      mdrSen: amounts.get("mdr")!,
      transactionFeeSen: amounts.get("transaction_fee")!,
      refundSen: amounts.get("refund")!,
      transferFeeSen: amounts.get("transfer_fee")!,
      netSen: amounts.get("net")!,
      destBankName: bankName,
      destAccountName: accountName,
      destBranch: branch,
      destAccountLast4: last4,
    },
  };
}

function pushTo<K>(map: Map<K, string[]>, key: K, value: string): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** `-Rp 4.440,00` -> { negative: true, sen: 444000 }; null when it is not exactly the §5.1 format or is
 * beyond a safe integer (never rounded). */
function parseAmount(value: string): { negative: boolean; sen: number } | null {
  const match = AMOUNT.exec(value.trim());
  if (!match) return null;
  const rupiah = match[2]!.replaceAll(".", "");
  const sen = Number(`${rupiah}${match[3]!}`);
  if (!Number.isSafeInteger(sen)) return null;
  return { negative: match[1] === "-", sen };
}

function collapse(value: string): string {
  // Control characters (NUL included: Postgres text cannot hold it) count as whitespace.
  return value.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
}

function normalizeLabel(label: string): string {
  return collapse(label).replace(/\s*:$/, "").toLowerCase();
}

/** A row's label and value: the first non-empty cell, and the rest (a label alone gets an empty value, so
 * a summary line with an empty amount is a bad amount, not a missing line). A one-cell row is split as
 * `Label: value`, or `Label Rp …` for a money line. */
function labelValueOf(row: readonly string[]): { label: string; value: string } | null {
  if (row.length >= 2) {
    const nonEmpty = row.filter((cell) => cell.trim() !== "");
    if (nonEmpty.length === 0) return null;
    return { label: nonEmpty[0]!, value: nonEmpty.slice(1).join(" ") };
  }
  const cell = row[0]?.trim() ?? "";
  const colon = /^([^:]{1,60}):\s*(.*)$/.exec(cell);
  if (colon) return { label: colon[1]!, value: colon[2]! };
  const money = /^(.{1,60}?)\s+([-−]?\s*(?:Rp|IDR)\b.*)$/i.exec(cell);
  if (money) return { label: money[1]!, value: money[2]! };
  return null;
}

// ---------- bodies as a grid ----------

interface Grid {
  /** Each table row as its cells' text (whitespace collapsed), plus each loose line of text outside a table
   * row as a one-cell row. */
  rows: string[][];
  /** All text, whitespace collapsed (for the payout id sentence). */
  text: string;
}

function textToGrid(text: string): Grid {
  const rows = text
    .split(/\r?\n/)
    // Control characters other than the tab separator become spaces (Postgres text cannot hold NUL).
    .map((line) => line.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").split("\t").map((cell) => cell.trim()))
    .filter((cells) => cells.some((cell) => cell !== ""));
  return { rows, text: collapse(text) };
}

// Tags whose content is never text: a comment, <style>, <script>, <title>, <template>, <head>.
const HTML_TOKEN =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|title|template|head)\b[^>]{0,2000}>[\s\S]*?(?:<\/\1\s*>|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]{0,2000}>|<\?[^>]{0,2000}>|<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]{0,2000}>|[^<]+|</gi;
const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "br", "center", "dd", "div", "dl", "dt", "footer", "form", "h1", "h2", "h3",
  "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "ul", "body", "html",
  "table", "thead", "tbody", "tfoot", "caption",
]);

interface OpenRow {
  depth: number;
  cells: string[];
  cell: string | null;
}

function htmlToGrid(html: string): Grid {
  const rows: string[][] = [];
  const open: OpenRow[] = [];
  const allText: string[] = [];
  let loose = "";
  let tableDepth = 0;

  const flushLoose = () => {
    const line = collapse(loose);
    if (line) rows.push([line]);
    loose = "";
  };
  const closeCell = (row: OpenRow) => {
    if (row.cell !== null) row.cells.push(collapse(row.cell));
    row.cell = null;
  };
  const closeRow = () => {
    const row = open.pop();
    if (!row) return;
    closeCell(row);
    if (row.cells.some((cell) => cell !== "")) rows.push(row.cells);
  };
  const append = (value: string) => {
    allText.push(value);
    const row = open.at(-1);
    if (row) row.cell = (row.cell ?? "") + value;
    else loose += value;
  };
  const boundary = () => {
    allText.push(" ");
    if (open.length > 0) append(" ");
    else flushLoose();
  };

  for (const match of html.matchAll(HTML_TOKEN)) {
    const [token, , slash, rawName] = match;
    if (rawName === undefined) {
      if (token.startsWith("<") && token !== "<") continue; // comment, skipped element, doctype, CDATA
      append(decodeEntities(token));
      continue;
    }
    const name = rawName.toLowerCase();
    const closing = slash === "/";
    if (name === "table") {
      boundary();
      if (closing) {
        while (open.length > 0 && open.at(-1)!.depth >= tableDepth) closeRow();
        tableDepth = Math.max(0, tableDepth - 1);
      } else {
        tableDepth += 1;
      }
      continue;
    }
    if (name === "tr") {
      allText.push(" ");
      if (open.length > 0 && open.at(-1)!.depth === tableDepth) closeRow(); // </tr>, or a <tr> left open
      if (!closing) {
        if (open.length === 0) flushLoose();
        else append(" ");
        open.push({ depth: tableDepth, cells: [], cell: null });
      }
      continue;
    }
    if (name === "td" || name === "th") {
      allText.push(" ");
      const row = open.at(-1);
      if (row && row.depth === tableDepth) {
        closeCell(row);
        if (!closing) row.cell = "";
      } else {
        boundary();
      }
      continue;
    }
    if (BLOCK_TAGS.has(name)) boundary();
  }
  while (open.length > 0) closeRow();
  flushLoose();
  return { rows, text: collapse(allText.join("")) };
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ge: "≥",
  le: "≤",
  bull: "•",
  middot: "·",
  minus: "−",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  copy: "©",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,10});/g, (entity, body: string) => {
    if (body.startsWith("#")) {
      const codePoint = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
    }
    return NAMED_ENTITIES[body] ?? entity;
  });
}
