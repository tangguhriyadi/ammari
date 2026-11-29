"use client";

import { useId } from "react";
import { PAID_FROM_SOURCES, type BusinessExpenseMethod, type PaidFromSource } from "@ammari/db/schema";
import { PAID_FROM_CHOICE_LABELS, PAID_FROM_MESSAGES, bankAmmariAllowedOn, isUnusualPaidFrom, showsOctNovHint } from "@/lib/paid-from/rules";

// "Dibayar dari" (docs/plans/books-from-october.md §7.1): a required radio group with NO
// preselection on a new record (A6: never a silent default). "Bank Ammari" is disabled for a date
// before 9 Oct 2026, with the reason; an unusual method and source pair only warns (Q-10).

/** The choice that can be saved: a Bank Ammari picked before the date moved to before 9 Oct 2026
 * counts as nothing chosen, so it is never submitted. */
export function selectablePaidFrom(value: PaidFromSource | null, date: string): PaidFromSource | null {
  return value === "bank" && !bankAmmariAllowedOn(date) ? null : value;
}

export function PaidFromField({
  value,
  onChange,
  date,
  method,
  error,
  disabled = false,
}: {
  value: PaidFromSource | null;
  onChange: (next: PaidFromSource) => void;
  /** The record's date (YYYY-MM-DD), "" while not typed. */
  date: string;
  /** The payment method, for the warning; null where the record has none (a legacy purchase). */
  method: BusinessExpenseMethod | null;
  error?: string;
  disabled?: boolean;
}) {
  // One radio group per instance: a list renders this once per phone card and once per table row,
  // and radios sharing a name would form one group across the whole document.
  const id = useId();
  const chosen = selectablePaidFrom(value, date);
  const bankClosed = !bankAmmariAllowedOn(date);
  const bankHintId = `${id}-bank-hint`;
  const octNovId = `${id}-oct-nov`;
  const errorId = `${id}-error`;
  const describedBy = [showsOctNovHint(date) ? octNovId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;

  return (
    <fieldset className="flex flex-col gap-1" aria-describedby={describedBy} disabled={disabled}>
      <legend className="text-sm font-medium text-neutral-900">
        Dibayar dari
        <span aria-hidden="true" className="ml-0.5 text-danger-700">
          *
        </span>
      </legend>
      {showsOctNovHint(date) && (
        <p id={octNovId} className="text-sm text-neutral-600">
          {PAID_FROM_MESSAGES.octNovHint}
        </p>
      )}
      {PAID_FROM_SOURCES.map((source) => {
        const unavailable = source === "bank" && bankClosed;
        return (
          <label key={source} className={`flex min-h-11 items-center gap-3 text-base ${unavailable ? "text-neutral-500" : "text-neutral-900"}`}>
            <input
              type="radio"
              name={id}
              value={source}
              checked={chosen === source}
              onChange={() => onChange(source)}
              disabled={unavailable}
              required
              aria-describedby={unavailable ? bankHintId : undefined}
              className="size-5 shrink-0 accent-brand"
            />
            <span>{PAID_FROM_CHOICE_LABELS[source]}</span>
          </label>
        );
      })}
      {bankClosed && (
        <p id={bankHintId} className="text-sm text-neutral-600">
          {PAID_FROM_MESSAGES.bankNotOpenedHint}
        </p>
      )}
      {/* Always rendered, so a screen reader announces the warning when it appears. Not a
          role="status": that is the toast's. */}
      <div aria-live="polite">
        {method !== null && isUnusualPaidFrom(method, chosen) && (
          <p className="rounded-md bg-warning-50 p-2 text-sm text-warning-700" data-testid="paid-from-warning">
            {PAID_FROM_MESSAGES.unusual}
          </p>
        )}
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-sm text-danger-700">
          {error}
        </p>
      )}
    </fieldset>
  );
}
