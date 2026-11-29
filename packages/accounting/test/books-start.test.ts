import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { journalEntries, postingIssues, postingRuns } from "@ammari/db/schema";
import { withRollback, withTriggerDisabled, type TestTx } from "@ammari/db/test-utils";
import { getBooksStart } from "../src/books-start";
import { checkPostingCompleteness, loadPostingContext, runPosting, type Database, type PostingSource } from "../src/runner";

// Release A of the books-from-October plan (docs/plans/books-from-october.md §4.1, §9, S1): the books
// start is read from `accounting_books` (migration 0066), and the runner leaves alone what it does not
// understand, so every later release can be rolled back onto this one:
//   - newer_rule:   an active journal written by a HIGHER rule_version than the running rule's is never
//                   reversed or re-derived (nor is an issue raised over it);
//   - before_books: an active journal dated before the books start is never reversed by a `none`
//                   outcome (moving the start later by mistake can never unpost a month).
//
// Each test runs in one rolled-back transaction on `ammari_test` (the test user owns the tables, so it
// may move the books start, as the migrator would). A scripted test source with a fresh key per test,
// so nothing depends on other suites' rows.

interface Script {
  version: number;
  outcome: "journal" | "none" | "issue";
  date: string;
  amount: number;
}

/** A source that behaves like a real rule: `none` before the context's posting start, otherwise
 * what the script says. */
function scriptedSource(key: { sourceType: string; sourceId: string; sourceEvent: string }, script: Script): PostingSource {
  return {
    name: "books_start_test",
    ruleVersion: script.version,
    async events(_db, context) {
      if (script.date < context.postingStartDate || script.outcome === "none") return [{ key, sourceDate: script.date, outcome: { kind: "none" } }];
      if (script.outcome === "issue") return [{ key, sourceDate: script.date, outcome: { kind: "issue", issueCode: "books_start_test_issue", details: {} } }];
      return [
        {
          key,
          sourceDate: script.date,
          outcome: {
            kind: "journal",
            description: "Uji awal buku",
            lines: [
              { accountCode: "1-1201", debit: script.amount, credit: 0 },
              { accountCode: "3-1001", debit: 0, credit: script.amount },
            ],
          },
        },
      ];
    },
  };
}

function newKey() {
  return { sourceType: "books_start_test", sourceId: randomUUID(), sourceEvent: "paid" };
}

async function run(tx: TestTx, source: PostingSource) {
  const result = await runPosting(tx as Database, { trigger: "cron", sources: [source] });
  await tx.execute(sql`set constraints all immediate`);
  await tx.execute(sql`set constraints all deferred`);
  return result;
}

async function setBooksStart(tx: TestTx, booksStart: string): Promise<void> {
  await tx.execute(sql`update accounting_books set books_start = ${booksStart}`);
}

async function journals(tx: TestTx, key: { sourceId: string }) {
  return tx
    .select({ kind: journalEntries.kind, ruleVersion: journalEntries.ruleVersion, reversedBy: journalEntries.reversedByEntryId, entryDate: journalEntries.entryDate })
    .from(journalEntries)
    .where(and(eq(journalEntries.sourceType, "books_start_test"), eq(journalEntries.sourceId, key.sourceId)))
    .orderBy(journalEntries.createdAt, journalEntries.entryNo);
}

async function active(tx: TestTx, key: { sourceId: string }) {
  return (await journals(tx, key)).filter((entry) => entry.kind !== "reversal" && entry.reversedBy === null);
}

async function runRow(tx: TestTx, runId: string) {
  const [row] = await tx
    .select({ newerRule: postingRuns.newerRuleCount, beforeBooks: postingRuns.beforeBooksCount, inserted: postingRuns.insertedCount, reversed: postingRuns.reversedCount })
    .from(postingRuns)
    .where(eq(postingRuns.id, runId));
  return row;
}

describe("getBooksStart", () => {
  test("reads accounting_books (2026-10-01 after 0068, was 2026-12-01 after 0066) and follows a change", async () => {
    await withRollback(async (tx) => {
      expect(await getBooksStart(tx as Database)).toBe("2026-10-01");
      await setBooksStart(tx, "2026-12-01");
      expect(await getBooksStart(tx as Database)).toBe("2026-12-01");
      expect((await loadPostingContext(tx as Database)).postingStartDate).toBe("2026-12-01");
      // An explicit start (tests, scripts) still wins.
      expect((await loadPostingContext(tx as Database, "2020-01-01")).postingStartDate).toBe("2020-01-01");
      await expect(loadPostingContext(tx as Database, "2026-12")).rejects.toThrow(/not a calendar date/);
    });
  });

  test("a missing row is an error, never a silent default", async () => {
    await withRollback(async (tx) => {
      await withTriggerDisabled(tx, "accounting_books", "accounting_books_guard", async () => {
        await tx.execute(sql`delete from accounting_books`);
      });
      await expect(getBooksStart(tx as Database)).rejects.toThrow(/accounting_books/);
    });
  });
});

describe("the runner reads the books start from the database", () => {
  test("an event before the start posts nothing; moving the start earlier posts it", async () => {
    await withRollback(async (tx) => {
      const key = newKey();
      const source = scriptedSource(key, { version: 1, outcome: "journal", date: "2026-10-15", amount: 10_000 });
      // Release A's start (0066), before 0068 moved it.
      await setBooksStart(tx, "2026-12-01");
      expect((await run(tx, source)).insertedCount).toBe(0);
      expect(await journals(tx, key)).toEqual([]);
      await setBooksStart(tx, "2026-10-01");
      expect((await run(tx, source)).insertedCount).toBe(1);
      expect(await active(tx, key)).toHaveLength(1);
    });
  });
});

describe("guard newer_rule", () => {
  test("a journal of a higher rule_version is never reversed or re-derived by an older rule", async () => {
    await withRollback(async (tx) => {
      const key = newKey();
      await run(tx, scriptedSource(key, { version: 2, outcome: "journal", date: "2026-12-05", amount: 10_000 }));
      expect((await active(tx, key)).map((entry) => entry.ruleVersion)).toEqual([2]);

      // The rolled-back release: rule v1, different lines.
      const older = await run(tx, scriptedSource(key, { version: 1, outcome: "journal", date: "2026-12-05", amount: 7_000 }));
      expect(older).toMatchObject({ insertedCount: 0, reversedCount: 0, unchangedCount: 0, newerRuleCount: 1, beforeBooksCount: 0 });
      expect(await runRow(tx, older.runId)).toEqual({ newerRule: 1, beforeBooks: 0, inserted: 0, reversed: 0 });

      // Its rule says "nothing to post": still left alone.
      const none = await run(tx, scriptedSource(key, { version: 1, outcome: "none", date: "2026-12-05", amount: 7_000 }));
      expect(none).toMatchObject({ reversedCount: 0, newerRuleCount: 1 });

      // Its rule raises an issue: no issue is recorded over the newer journal.
      const issue = await run(tx, scriptedSource(key, { version: 1, outcome: "issue", date: "2026-12-05", amount: 7_000 }));
      expect(issue).toMatchObject({ issueCount: 0, newerRuleCount: 1 });
      const issues = await tx.select().from(postingIssues).where(and(eq(postingIssues.sourceId, key.sourceId), isNull(postingIssues.resolvedAt)));
      expect(issues).toEqual([]);

      const [entry] = await active(tx, key);
      expect(entry?.ruleVersion).toBe(2);
      expect(await journals(tx, key)).toHaveLength(1);
    });
  });

  test("re-checked inside the key's lock: a newer journal written after the run's pre-read is left alone", async () => {
    await withRollback(async (tx) => {
      // One run, two sources on one key: the v2 source posts it after the run pre-read the active
      // journals (none), so only the in-transaction re-check in applyPlanned can stop the v1 source.
      const key2 = newKey();
      const both = await runPosting(tx as Database, {
        trigger: "cron",
        sources: [
          scriptedSource(key2, { version: 2, outcome: "journal", date: "2026-12-05", amount: 10_000 }),
          scriptedSource(key2, { version: 1, outcome: "journal", date: "2026-12-05", amount: 7_000 }),
        ],
      });
      expect(both).toMatchObject({ insertedCount: 1, reversedCount: 0, newerRuleCount: 1 });
      expect((await active(tx, key2)).map((entry) => entry.ruleVersion)).toEqual([2]);
      expect(await journals(tx, key2)).toHaveLength(1);
    });
  });

  test("the same or a lower stored version is re-derived as before (a rule bump still reposts)", async () => {
    await withRollback(async (tx) => {
      const key = newKey();
      await run(tx, scriptedSource(key, { version: 1, outcome: "journal", date: "2026-12-05", amount: 10_000 }));
      const bumped = await run(tx, scriptedSource(key, { version: 2, outcome: "journal", date: "2026-12-05", amount: 10_000 }));
      expect(bumped).toMatchObject({ insertedCount: 1, reversedCount: 1, newerRuleCount: 0 });
      expect((await active(tx, key)).map((entry) => entry.ruleVersion)).toEqual([2]);
    });
  });
});

describe("guard before_books", () => {
  test("a journal dated before the books start is not reversed when the start moves later", async () => {
    await withRollback(async (tx) => {
      const key = newKey();
      const source = scriptedSource(key, { version: 1, outcome: "journal", date: "2026-12-05", amount: 10_000 });
      expect((await run(tx, source)).insertedCount).toBe(1);

      // The start moved later by mistake: the rule now says `none` for 5 Dec.
      await setBooksStart(tx, "2027-01-01");
      const moved = await run(tx, source);
      expect(moved).toMatchObject({ insertedCount: 0, reversedCount: 0, newerRuleCount: 0, beforeBooksCount: 1 });
      expect(await runRow(tx, moved.runId)).toEqual({ newerRule: 0, beforeBooks: 1, inserted: 0, reversed: 0 });
      expect(await active(tx, key)).toHaveLength(1);
    });
  });

  test("a `none` for a journal on or after the start still reverses it (behaviour kept)", async () => {
    await withRollback(async (tx) => {
      const key = newKey();
      await run(tx, scriptedSource(key, { version: 1, outcome: "journal", date: "2026-12-05", amount: 10_000 }));
      const gone = await run(tx, scriptedSource(key, { version: 1, outcome: "none", date: "2026-12-05", amount: 10_000 }));
      expect(gone).toMatchObject({ reversedCount: 1, beforeBooksCount: 0 });
      expect(await active(tx, key)).toEqual([]);
    });
  });
});

describe("idempotent", () => {
  test("running twice with both guards in play changes nothing the second time", async () => {
    await withRollback(async (tx) => {
      const newer = newKey();
      const early = newKey();
      await run(tx, scriptedSource(newer, { version: 3, outcome: "journal", date: "2027-01-10", amount: 5_000 }));
      await run(tx, scriptedSource(early, { version: 1, outcome: "journal", date: "2026-12-10", amount: 6_000 }));
      await setBooksStart(tx, "2027-01-01");
      const sources = [
        scriptedSource(newer, { version: 1, outcome: "journal", date: "2027-01-10", amount: 9_000 }),
        scriptedSource(early, { version: 1, outcome: "journal", date: "2026-12-10", amount: 6_000 }),
      ];
      const counts = async () => {
        const result = await runPosting(tx as Database, { trigger: "cron", sources });
        return { inserted: result.insertedCount, reversed: result.reversedCount, newer: result.newerRuleCount, before: result.beforeBooksCount };
      };
      const first = await counts();
      const second = await counts();
      expect(first).toEqual({ inserted: 0, reversed: 0, newer: 1, before: 1 });
      expect(second).toEqual(first);
      expect(await journals(tx, newer)).toHaveLength(1);
      expect(await journals(tx, early)).toHaveLength(1);
    });
  });
});

describe("checkPostingCompleteness uses the database start", () => {
  const WINDOW = { from: "2026-10-01", to: "2026-11-30" };

  test("an October event is outside the books until the start moves to 1 Oct, then a gap", async () => {
    await withRollback(async (tx) => {
      const key = newKey();
      const sources = [scriptedSource(key, { version: 1, outcome: "journal", date: "2026-10-20", amount: 10_000 })];
      await setBooksStart(tx, "2026-12-01");
      const before = await checkPostingCompleteness(tx as Database, WINDOW, { sources });
      expect(before.gaps.filter((gap) => gap.key.sourceId === key.sourceId)).toEqual([]);
      expect(before.checkedEvents).toBe(0);
      await setBooksStart(tx, "2026-10-01");
      const after = await checkPostingCompleteness(tx as Database, WINDOW, { sources });
      expect(after.gaps.map((gap) => `${gap.key.sourceId}:${gap.status}`)).toEqual([`${key.sourceId}:missing`]);
    });
  });

  test("journals the guards leave alone are counted, never reported as gaps", async () => {
    await withRollback(async (tx) => {
      const newer = newKey();
      const early = newKey();
      await run(tx, scriptedSource(newer, { version: 2, outcome: "journal", date: "2027-01-10", amount: 5_000 }));
      await run(tx, scriptedSource(early, { version: 1, outcome: "journal", date: "2026-12-10", amount: 6_000 }));
      await setBooksStart(tx, "2027-01-01");
      const report = await checkPostingCompleteness(
        tx as Database,
        { from: "2026-12-01", to: "2027-01-31" },
        {
          sources: [
            scriptedSource(newer, { version: 1, outcome: "journal", date: "2027-01-10", amount: 9_000 }),
            scriptedSource(early, { version: 1, outcome: "journal", date: "2026-12-10", amount: 6_000 }),
          ],
        },
      );
      expect(report.gaps).toEqual([]);
      expect(report).toMatchObject({ newerRule: 1, beforeBooks: 1 });
    });
  });
});
