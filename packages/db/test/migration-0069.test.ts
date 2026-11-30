import { rmSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { dropScratchDatabase, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0069 (record_attachments, docs/plans/books-from-october.md §3.4, session S7). Upgrades a database
// at 0068 holding the previous release's proofs, journal attachments and PO notas, then checks:
//   - the backfill: one "Bukti bayar" row per expense/payment proof and journal attachment (recorder and
//     created_at copied), one row per PO nota (its note when 3-200 characters after trimming, else "Nota
//     pembelian"; voided ones copied voided);
//   - the purchase_attachments mirror both ways (the previous release's insert and void; this release's add
//     and void), and that a PO may void its last nota;
//   - the count guard: an 11th active attachment refused, the last active one of a money-out record never
//     voided, concurrent adds on one record serialised; only manual/opening journals and legacy purchases;
//   - ensure_first: the previous release's expense, payment and journal inserts get their row at commit;
//   - description and void rules; the append-only guard.
// One disposable database of its own; every check commits for real (the deferred trigger fires at COMMIT).

const DATABASE = "ammari_scratch_migration_0069";
const SHA = "a".repeat(64);

type Client = ReturnType<typeof postgres>;
type Tx = postgres.TransactionSql;
let client: Client;
let other: Client;
let upTo0068: string;
let upTo0069: string;

type Key = "expense" | "expenseFile" | "expenseVoided" | "purchase" | "payment" | "paymentFile" | "journalFile" | "journal" | "journalWithout"
  | "notaGood" | "notaShort" | "notaNull" | "notaLong" | "notaVoided" | "legacy";
const ids = {} as Record<Key, string>;
let staffId = "";
let supplierId = "";
let fabricId = "";
let seq = 0;

type Purpose = "expense_proof" | "payment_proof" | "purchase_invoice" | "journal_attachment" | "legacy_purchase_proof";

async function file(c: Client | Tx, purpose: Purpose): Promise<string> {
  seq += 1;
  const [row] = await c`
    insert into private_files (purpose, storage_key, content_type, byte_size, sha256, original_filename,
      original_content_type, original_byte_size, original_sha256, uploaded_by_staff_user_id)
    values (${purpose}, ${`k/0069-${seq}.jpg`}, 'image/jpeg', 1000, ${SHA}, 'bukti.jpg', 'image/jpeg', 1000, ${SHA}, ${staffId})
    returning id`;
  return row!.id as string;
}

/** The previous release's expense insert: the proof column only, no attachment row. */
async function insertExpense(c: Client | Tx, date = "2026-10-05"): Promise<{ id: string; fileId: string }> {
  const fileId = await file(c, "expense_proof");
  seq += 1;
  const [row] = await c`
    insert into business_expenses (expense_no, expense_date, category, amount, method, proof_file_id, recorded_by_staff_user_id, paid_from, paid_from_set_at)
    values (${`BYA-202610-${String(seq).padStart(3, "0")}`}, ${date}, 'packaging', 150000, 'transfer', ${fileId}, ${staffId}, 'owner_personal', now()) returning id`;
  return { id: row!.id as string, fileId };
}

async function insertPayment(c: Client | Tx, purchaseId: string): Promise<{ id: string; fileId: string }> {
  const fileId = await file(c, "payment_proof");
  seq += 1;
  const [row] = await c`
    insert into supplier_payments (payment_no, target_type, purchase_id, supplier_id, supplier_name, paid_at, amount, method, proof_file_id, recorded_by_staff_user_id, paid_from, paid_from_set_at)
    values (${`BYR-202610-${String(seq).padStart(3, "0")}`}, 'purchase', ${purchaseId}, ${supplierId}, 'Toko Kain', '2026-10-06', 1000, 'transfer', ${fileId}, ${staffId}, 'owner_personal', now()) returning id`;
  return { id: row!.id as string, fileId };
}

async function insertPurchase(c: Client | Tx): Promise<string> {
  seq += 1;
  const [row] = await c`
    insert into purchases (purchase_no, supplier_id, ordered_at, created_by_staff_user_id)
    values (${`PO-202610-${String(seq).padStart(3, "0")}`}, ${supplierId}, '2026-10-01', ${staffId}) returning id`;
  return row!.id as string;
}

/** The previous release's nota (attachPurchaseInvoice). */
async function insertNota(c: Client | Tx, purchaseId: string, note: string | null): Promise<{ id: string; fileId: string }> {
  const fileId = await file(c, "purchase_invoice");
  const [row] = await c`
    insert into purchase_attachments (purchase_id, kind, file_id, note, created_by_staff_user_id)
    values (${purchaseId}, 'invoice', ${fileId}, ${note}, ${staffId}) returning id`;
  return { id: row!.id as string, fileId };
}

/** A balanced journal (its lines in the same transaction: journal_entry_balanced is deferred). */
async function insertJournal(c: Client | Tx, kind: "manual" | "system", attachmentFileId: string | null): Promise<string> {
  if ("begin" in c) return (await c.begin((tx) => insertJournal(tx, kind, attachmentFileId))) as string;
  seq += 1;
  const entryNo = `JU-202610-${String(seq).padStart(4, "0")}`;
  const [entry] =
    kind === "manual"
      ? await c`
          insert into journal_entries (entry_no, entry_date, kind, description, posted_by_staff_user_id, attachment_file_id, attachment_file_purpose)
          values (${entryNo}, '2026-10-15', 'manual', 'Uji 0069', ${staffId}, ${attachmentFileId}, ${attachmentFileId === null ? null : "journal_attachment"}) returning id`
      : await c`
          insert into journal_entries (entry_no, entry_date, kind, description, source_type, source_id, source_event, rule_version)
          values (${entryNo}, '2026-10-15', 'system', 'Uji 0069', 'uji', ${`src-${seq}`}, 'posted', 1) returning id`;
  await c`insert into journal_lines (entry_id, line_no, account_code, debit) values (${entry!.id}, 1, '1-1501', 10)`;
  await c`insert into journal_lines (entry_id, line_no, account_code, credit) values (${entry!.id}, 2, '3-1001', 10)`;
  return entry!.id as string;
}

async function legacyFabric(c: Client | Tx, refType: "manual" | "goods_receipt" = "manual"): Promise<string> {
  const [row] = await c`
    insert into fabric_stock_movements (fabric_id, qty, value_amount, type, ref_type, ref_id, purchased_at, supplier, created_by_staff_user_id)
    values (${fabricId}, 10, 1000000, 'purchase', ${refType}, ${refType === "goods_receipt" ? `gri-${seq}` : null}, '2026-10-03', 'Toko Lama', ${staffId}) returning id`;
  return row!.id as string;
}

/** This release's add: an attachment row for a fresh file of the target's purpose. */
async function addAttachment(
  c: Client | Tx,
  target: { type: "business_expense" | "supplier_payment" | "purchase" | "journal_entry" | "legacy_purchase_fabric"; id: string },
  description = "Bukti transfer",
): Promise<string> {
  const purpose: Purpose = {
    business_expense: "expense_proof",
    supplier_payment: "payment_proof",
    purchase: "purchase_invoice",
    journal_entry: "journal_attachment",
    legacy_purchase_fabric: "legacy_purchase_proof",
  }[target.type] as Purpose;
  const column = {
    business_expense: "business_expense_id",
    supplier_payment: "supplier_payment_id",
    purchase: "purchase_id",
    journal_entry: "journal_entry_id",
    legacy_purchase_fabric: "fabric_stock_movement_id",
  }[target.type];
  const fileId = await file(c, purpose);
  const [row] = await c.unsafe(
    `insert into record_attachments (target_type, ${column}, file_id, file_purpose, description, created_by_staff_user_id)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [target.type, target.id, fileId, purpose, description, staffId],
  );
  return row!.id as string;
}

async function voidAttachment(c: Client | Tx, id: string, reason = "Salah file"): Promise<void> {
  await c`update record_attachments set voided_at = now(), voided_by_staff_user_id = ${staffId}, void_reason = ${reason} where id = ${id}`;
}

const activeCount = async (c: Client | Tx, column: string, id: string) =>
  Number((await c.unsafe(`select count(*)::int as n from record_attachments where ${column} = $1 and voided_at is null`, [id]))[0]!.n);

/** The database's own message from a refused statement. */
async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the statement was accepted although it had to be refused");
}

async function setUpPreviousRelease(): Promise<void> {
  const [role] = await client`select id from roles where key = 'owner'`;
  const [staff] = await client`insert into staff_users (name, email, role_id) values ('Owner', ${`owner-${Math.random()}@example.test`}, ${role!.id}) returning id`;
  staffId = staff!.id as string;
  const [supplier] = await client`insert into suppliers (name) values ('Toko Kain') returning id`;
  supplierId = supplier!.id as string;
  const [fabric] = await client`insert into fabrics (name) values ('Katun 0069') returning id`;
  fabricId = fabric!.id as string;

  const expense = await insertExpense(client);
  ids.expense = expense.id;
  ids.expenseFile = expense.fileId;
  const voided = await insertExpense(client);
  ids.expenseVoided = voided.id;
  await client`update business_expenses set voided_at = now(), voided_by_staff_user_id = ${staffId}, void_reason = 'Salah input' where id = ${voided.id}`;

  ids.purchase = await insertPurchase(client);
  const payment = await insertPayment(client, ids.purchase);
  ids.payment = payment.id;
  ids.paymentFile = payment.fileId;

  ids.journalFile = await file(client, "journal_attachment");
  ids.journal = await insertJournal(client, "manual", ids.journalFile);
  ids.journalWithout = await insertJournal(client, "manual", null);

  ids.notaGood = (await insertNota(client, ids.purchase, "  Nota kain Oktober  ")).fileId;
  ids.notaShort = (await insertNota(client, ids.purchase, "ab")).fileId;
  ids.notaNull = (await insertNota(client, ids.purchase, null)).fileId;
  ids.notaLong = (await insertNota(client, ids.purchase, "x".repeat(201))).fileId;
  const voidedNota = await insertNota(client, ids.purchase, "Nota salah");
  ids.notaVoided = voidedNota.fileId;
  await client`update purchase_attachments set voided_at = now(), voided_by_staff_user_id = ${staffId}, void_reason = 'Salah PO' where id = ${voidedNota.id}`;

  ids.legacy = await legacyFabric(client);
}

beforeAll(async () => {
  upTo0068 = migrationsUpTo(68);
  upTo0069 = migrationsUpTo(69);
  await recreateScratchDatabase(DATABASE);
  client = postgres(scratchUrl(DATABASE), { max: 4, onnotice: () => {} });
  other = postgres(scratchUrl(DATABASE), { max: 2, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: upTo0068 });
  await setUpPreviousRelease();
  await migrate(drizzle(client), { migrationsFolder: upTo0069 });
}, 90_000);

afterAll(async () => {
  await other?.end();
  await client?.end();
  for (const dir of [upTo0068, upTo0069]) if (dir) rmSync(dir, { recursive: true, force: true });
  await dropScratchDatabase(DATABASE);
});

describe("the backfill", () => {
  test("every existing proof and journal attachment is attachment #1, 'Bukti bayar', by the recorder at the record's time", async () => {
    const rows = await client`
      select r.target_type, r.file_id, r.description, r.created_by_staff_user_id, r.created_at, r.voided_at,
        coalesce(e.created_at, p.created_at, j.created_at) as record_created_at
      from record_attachments r
      left join business_expenses e on e.id = r.business_expense_id
      left join supplier_payments p on p.id = r.supplier_payment_id
      left join journal_entries j on j.id = r.journal_entry_id
      where r.target_type <> 'purchase'
      order by r.target_type`;
    const expenses = await client`select count(*)::int as n from business_expenses`;
    const payments = await client`select count(*)::int as n from supplier_payments`;
    const journals = await client`select count(*)::int as n from journal_entries where attachment_file_id is not null`;
    expect(rows.filter((row) => row.target_type === "business_expense")).toHaveLength(expenses[0]!.n);
    expect(rows.filter((row) => row.target_type === "supplier_payment")).toHaveLength(payments[0]!.n);
    expect(rows.filter((row) => row.target_type === "journal_entry")).toHaveLength(journals[0]!.n);
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.description).toBe("Bukti bayar");
      expect(row.created_by_staff_user_id).toBe(staffId);
      expect(row.created_at).toEqual(row.record_created_at);
      // A voided record keeps its proof: the attachment itself is not voided.
      expect(row.voided_at).toBeNull();
    }
    expect(rows.map((row) => row.file_id)).toEqual(expect.arrayContaining([ids.expenseFile, ids.paymentFile, ids.journalFile]));
  });

  test("a journal without an attachment and a legacy purchase get no row", async () => {
    expect(await activeCount(client, "journal_entry_id", ids.journalWithout)).toBe(0);
    expect(await activeCount(client, "fabric_stock_movement_id", ids.legacy)).toBe(0);
  });

  test("every PO nota is a row: its trimmed note when 3-200 characters, else 'Nota pembelian'; a voided one copied voided", async () => {
    const rows = await client`
      select r.file_id, r.description, r.voided_at, r.voided_by_staff_user_id, r.void_reason, r.created_at, a.created_at as nota_created_at, a.voided_at as nota_voided_at
      from record_attachments r join purchase_attachments a on a.file_id = r.file_id
      where r.target_type = 'purchase' and r.purchase_id = ${ids.purchase}`;
    const byFile = new Map(rows.map((row) => [row.file_id as string, row]));
    expect(rows).toHaveLength(5);
    expect(byFile.get(ids.notaGood)!.description).toBe("Nota kain Oktober");
    expect(byFile.get(ids.notaShort)!.description).toBe("Nota pembelian");
    expect(byFile.get(ids.notaNull)!.description).toBe("Nota pembelian");
    expect(byFile.get(ids.notaLong)!.description).toBe("Nota pembelian");
    const voided = byFile.get(ids.notaVoided)!;
    expect(voided.description).toBe("Nota salah");
    expect(voided.voided_at).toEqual(voided.nota_voided_at);
    expect(voided.voided_by_staff_user_id).toBe(staffId);
    expect(voided.void_reason).toBe("Salah PO");
    for (const row of rows) expect(row.created_at).toEqual(row.nota_created_at);
  });

  test("private_files accepts the new legacy_purchase_proof purpose", async () => {
    expect(await file(client, "legacy_purchase_proof")).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("the purchase_attachments mirror", () => {
  test("the previous release's nota insert and void appear in record_attachments", async () => {
    const purchase = await insertPurchase(client);
    const nota = await insertNota(client, purchase, "Nota baru dari rilis lama");
    const [row] = await client`select description, voided_at from record_attachments where file_id = ${nota.fileId}`;
    expect(row).toMatchObject({ description: "Nota baru dari rilis lama", voided_at: null });

    await client`update purchase_attachments set voided_at = now(), voided_by_staff_user_id = ${staffId}, void_reason = 'X' where id = ${nota.id}`;
    const [after] = await client`select void_reason, voided_at from record_attachments where file_id = ${nota.fileId}`;
    // purchase_attachments only asks for a non-blank reason; the mirror keeps it as it is.
    expect(after!.void_reason).toBe("X");
    expect(after!.voided_at).not.toBeNull();
  });

  test("this release's nota add and void appear in purchase_attachments, so a rolled-back release lists the same notas", async () => {
    const purchase = await insertPurchase(client);
    const attachment = await addAttachment(client, { type: "purchase", id: purchase }, "Nota toko");
    const [pa] = await client`
      select a.note, a.kind, a.voided_at from purchase_attachments a join record_attachments r on r.file_id = a.file_id where r.id = ${attachment}`;
    expect(pa).toMatchObject({ note: "Nota toko", kind: "invoice", voided_at: null });
    expect((await client`select count(*)::int as n from record_attachments where purchase_id = ${purchase}`)[0]!.n).toBe(1);

    await voidAttachment(client, attachment, "Nota dobel");
    const [voided] = await client`
      select a.void_reason, a.voided_at from purchase_attachments a join record_attachments r on r.file_id = a.file_id where r.id = ${attachment}`;
    expect(voided!.void_reason).toBe("Nota dobel");
    expect(voided!.voided_at).not.toBeNull();
  });

  test("a PO may void its last nota (0-10, Q-15), and may take a 10th nota through either table", async () => {
    const purchase = await insertPurchase(client);
    const only = await addAttachment(client, { type: "purchase", id: purchase });
    await voidAttachment(client, only);
    expect(await activeCount(client, "purchase_id", purchase)).toBe(0);

    for (let n = 0; n < 9; n += 1) await addAttachment(client, { type: "purchase", id: purchase });
    // The 10th through the old table, the 10th row's echo must not count as an 11th.
    await insertNota(client, purchase, "Nota kesepuluh");
    expect(await activeCount(client, "purchase_id", purchase)).toBe(10);
    expect(await refusal(() => insertNota(client, purchase, "Nota kesebelas"))).toMatch(/at most 10/);
    expect(await refusal(() => addAttachment(client, { type: "purchase", id: purchase }))).toMatch(/at most 10/);
  });

  test("a 10th nota added through record_attachments mirrors without being counted twice", async () => {
    const purchase = await insertPurchase(client);
    for (let n = 0; n < 10; n += 1) await addAttachment(client, { type: "purchase", id: purchase });
    expect((await client`select count(*)::int as n from purchase_attachments where purchase_id = ${purchase} and voided_at is null`)[0]!.n).toBe(10);
  });
});

describe("the count guard", () => {
  test("an 11th active attachment on a money-out record is refused; a voided one frees a place", async () => {
    const { id } = await insertExpense(client);
    // #1 is the deferred ensure_first row (the previous-release insert committed above).
    expect(await activeCount(client, "business_expense_id", id)).toBe(1);
    const added: string[] = [];
    for (let n = 0; n < 9; n += 1) added.push(await addAttachment(client, { type: "business_expense", id }));
    expect(await activeCount(client, "business_expense_id", id)).toBe(10);
    const message = await refusal(() => addAttachment(client, { type: "business_expense", id }));
    expect(message).toMatch(/at most 10/);

    await voidAttachment(client, added[0]!);
    await addAttachment(client, { type: "business_expense", id });
    expect(await activeCount(client, "business_expense_id", id)).toBe(10);
  });

  test("the last active attachment of a money-out record cannot be voided; with a replacement it can", async () => {
    const { id } = await insertExpense(client);
    const [first] = await client`select id from record_attachments where business_expense_id = ${id}`;
    expect(await refusal(() => voidAttachment(client, first!.id as string))).toMatch(/last active attachment/);

    await addAttachment(client, { type: "business_expense", id }, "Pengganti");
    await voidAttachment(client, first!.id as string);
    expect(await activeCount(client, "business_expense_id", id)).toBe(1);

    const payment = await insertPayment(client, ids.purchase);
    const [paymentFirst] = await client`select id from record_attachments where supplier_payment_id = ${payment.id}`;
    expect(await refusal(() => voidAttachment(client, paymentFirst!.id as string))).toMatch(/last active attachment/);
  });

  test("the last active attachment of a legacy purchase and of a manual journal cannot be voided either", async () => {
    const legacy = await legacyFabric(client);
    const legacyFirst = await addAttachment(client, { type: "legacy_purchase_fabric", id: legacy }, "Nota toko lama");
    expect(await refusal(() => voidAttachment(client, legacyFirst))).toMatch(/last active attachment/);

    const [journalFirst] = await client`select id from record_attachments where journal_entry_id = ${ids.journal}`;
    expect(await refusal(() => voidAttachment(client, journalFirst!.id as string))).toMatch(/last active attachment/);
  });

  test("concurrent adds on one record serialise: with 9 active, exactly one of two concurrent adds succeeds", async () => {
    const { id } = await insertExpense(client);
    for (let n = 0; n < 8; n += 1) await addAttachment(client, { type: "business_expense", id });
    expect(await activeCount(client, "business_expense_id", id)).toBe(9);

    let releaseFirst!: () => void;
    const firstHolds = new Promise<void>((resolve) => (releaseFirst = resolve));
    let firstInserted!: () => void;
    const firstReady = new Promise<void>((resolve) => (firstInserted = resolve));

    const first = client.begin(async (tx) => {
      await addAttachment(tx, { type: "business_expense", id }, "Pertama");
      firstInserted();
      await firstHolds;
    });
    await firstReady;
    // The second waits on the parent lock the first holds; it must not count before the first commits.
    const second = other.begin(async (tx) => addAttachment(tx, { type: "business_expense", id }, "Kedua"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const waiting = await client`
      select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    expect(waiting[0]!.n).toBeGreaterThanOrEqual(1);
    releaseFirst();

    const results = await Promise.allSettled([first, second]);
    expect(results[0]!.status).toBe("fulfilled");
    expect(results[1]!.status).toBe("rejected");
    expect(String((results[1] as PromiseRejectedResult).reason)).toMatch(/at most 10/);
    expect(await activeCount(client, "business_expense_id", id)).toBe(10);
  });

  test("an add is refused outside READ COMMITTED", async () => {
    const { id } = await insertExpense(client);
    const message = await refusal(() => client.begin("isolation level repeatable read", (tx) => addAttachment(tx, { type: "business_expense", id })));
    expect(message).toMatch(/READ COMMITTED/);
  });

  test("only a manual or opening journal, and only a legacy purchase movement, take attachments", async () => {
    const system = await insertJournal(client, "system", null);
    expect(await refusal(() => addAttachment(client, { type: "journal_entry", id: system }))).toMatch(/only manual and opening journals/);
    expect(await addAttachment(client, { type: "journal_entry", id: ids.journalWithout }, "Rekening koran")).toMatch(/^[0-9a-f-]{36}$/);

    const receiptRow = await legacyFabric(client, "goods_receipt");
    expect(await refusal(() => addAttachment(client, { type: "legacy_purchase_fabric", id: receiptRow }))).toMatch(/not a legacy purchase/);
  });

  test("a file's purpose must fit the target", async () => {
    const { id } = await insertExpense(client);
    const paymentFile = await file(client, "payment_proof");
    const message = await refusal(
      () => client`
        insert into record_attachments (target_type, business_expense_id, file_id, file_purpose, description, created_by_staff_user_id)
        values ('business_expense', ${id}, ${paymentFile}, 'payment_proof', 'Bukti', ${staffId})`,
    );
    expect(message).toMatch(/record_attachments_file_purpose_check/);
  });
});

describe("ensure_first (the previous release's single-file inserts)", () => {
  test("an expense, a payment and a journal inserted with only the old column get 'Bukti bayar' at commit", async () => {
    let expense = { id: "", fileId: "" };
    await client.begin(async (tx) => {
      expense = await insertExpense(tx);
      // Not yet: the trigger is deferred to COMMIT.
      expect((await tx`select count(*)::int as n from record_attachments where file_id = ${expense.fileId}`)[0]!.n).toBe(0);
    });
    const [row] = await client`select target_type, business_expense_id, description, created_by_staff_user_id from record_attachments where file_id = ${expense.fileId}`;
    expect(row).toMatchObject({ target_type: "business_expense", business_expense_id: expense.id, description: "Bukti bayar", created_by_staff_user_id: staffId });

    const payment = await insertPayment(client, ids.purchase);
    expect((await client`select description from record_attachments where file_id = ${payment.fileId}`)[0]!.description).toBe("Bukti bayar");

    const journalFile = await file(client, "journal_attachment");
    const journal = await insertJournal(client, "manual", journalFile);
    expect((await client`select journal_entry_id from record_attachments where file_id = ${journalFile}`)[0]!.journal_entry_id).toBe(journal);
  });

  test("the new release's own attachment #1 for that file is kept (no second row, its description stays)", async () => {
    let expense = { id: "", fileId: "" };
    await client.begin(async (tx) => {
      expense = await insertExpense(tx);
      await tx`
        insert into record_attachments (target_type, business_expense_id, file_id, file_purpose, description, created_by_staff_user_id)
        values ('business_expense', ${expense.id}, ${expense.fileId}, 'expense_proof', 'Struk toko plastik', ${staffId})`;
    });
    const rows = await client`select description from record_attachments where business_expense_id = ${expense.id}`;
    expect(rows.map((row) => row.description)).toEqual(["Struk toko plastik"]);
  });
});

describe("description and void rules, append-only", () => {
  test("a description of 2 or 201 characters, or untrimmed, is refused; 3 and 200 are accepted", async () => {
    const { id } = await insertExpense(client);
    expect(await refusal(() => addAttachment(client, { type: "business_expense", id }, "ab"))).toMatch(/record_attachments_description_check/);
    expect(await refusal(() => addAttachment(client, { type: "business_expense", id }, "x".repeat(201)))).toMatch(/record_attachments_description_check/);
    expect(await refusal(() => addAttachment(client, { type: "business_expense", id }, " abc "))).toMatch(/record_attachments_description_check/);
    await addAttachment(client, { type: "business_expense", id }, "abc");
    const long = await addAttachment(client, { type: "business_expense", id }, "y".repeat(200));
    expect(await refusal(() => client`update record_attachments set description = 'ab', description_updated_at = now(), description_updated_by_staff_user_id = ${staffId} where id = ${long}`)).toMatch(
      /record_attachments_description_check/,
    );
  });

  test("a description is edited with its stamp while not voided; never without the stamp, never after the void", async () => {
    const { id } = await insertExpense(client);
    const extra = await addAttachment(client, { type: "business_expense", id });
    expect(await refusal(() => client`update record_attachments set description = 'Tanpa stempel' where id = ${extra}`)).toMatch(/carries description_updated_at/);
    await client`update record_attachments set description = 'Bukti transfer BCA', description_updated_at = now(), description_updated_by_staff_user_id = ${staffId} where id = ${extra}`;
    expect((await client`select description from record_attachments where id = ${extra}`)[0]!.description).toBe("Bukti transfer BCA");

    await voidAttachment(client, extra);
    expect(await refusal(() => client`update record_attachments set description = 'Lagi', description_updated_at = now(), description_updated_by_staff_user_id = ${staffId} where id = ${extra}`)).toMatch(
      /already been voided/,
    );
  });

  test("a void needs the whole triple and a non-blank reason; DELETE and any other change are refused", async () => {
    const { id } = await insertExpense(client);
    const extra = await addAttachment(client, { type: "business_expense", id });
    expect(await refusal(() => client`update record_attachments set voided_at = now() where id = ${extra}`)).toMatch(/record_attachments_voided_triple_check/);
    expect(await refusal(() => voidAttachment(client, extra, "   "))).toMatch(/record_attachments_voided_triple_check/);
    expect(await refusal(() => voidAttachment(client, extra, "x".repeat(501)))).toMatch(/record_attachments_voided_triple_check/);
    const otherFile = await file(client, "expense_proof");
    expect(await refusal(() => client`update record_attachments set file_id = ${otherFile} where id = ${extra}`)).toMatch(/append-only/);
    expect(await refusal(() => client`update record_attachments set created_at = now() - interval '1 day' where id = ${extra}`)).toMatch(/append-only/);
    expect(await refusal(() => client`delete from record_attachments where id = ${extra}`)).toMatch(/never deleted/);
    expect(
      await refusal(
        () => client`
          insert into record_attachments (target_type, business_expense_id, file_id, file_purpose, description, created_by_staff_user_id, voided_at, voided_by_staff_user_id, void_reason)
          values ('business_expense', ${id}, ${otherFile}, 'expense_proof', 'Sudah batal', ${staffId}, now(), ${staffId}, 'Langsung batal')`,
      ),
    ).toMatch(/never already voided/);

    await voidAttachment(client, extra);
    expect(await refusal(() => voidAttachment(client, extra, "Dua kali"))).toMatch(/already been voided/);
  });

  test("a file belongs to one attachment only", async () => {
    const { id, fileId } = await insertExpense(client);
    const message = await refusal(
      () => client`
        insert into record_attachments (target_type, business_expense_id, file_id, file_purpose, description, created_by_staff_user_id)
        values ('business_expense', ${id}, ${fileId}, 'expense_proof', 'Dobel', ${staffId})`,
    );
    expect(message).toMatch(/record_attachments_file_id_unique/);
  });
});
