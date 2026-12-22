import { addCalendarDays, calendarDaysBetween, isCalendarDate, jakartaDate } from "@ammari/commerce/jakarta-day";

// The "Pengunjung" date range (docs/plans/visitor-analytics.md §6): `?range=today|7d|30d|custom&from=&to=`.
// Pure. Whole Jakarta calendar days only, because the rollups are per day. "7 hari" and "30 hari"
// include today. An unknown range or an invalid custom range is the default, never an error.

export const VISITOR_RANGES = ["today", "7d", "30d", "custom"] as const;
export type VisitorRange = (typeof VISITOR_RANGES)[number];

export const DEFAULT_VISITOR_RANGE: VisitorRange = "7d";

/** Longest custom range, inclusive of both ends. */
export const MAX_CUSTOM_RANGE_DAYS = 366;

export interface VisitorRangeParams {
  range?: string;
  from?: string;
  to?: string;
}

type SearchParamValue = string | string[] | undefined;

/** The first value of each param, so a repeated key never reaches resolveVisitorRange as an array. */
export function visitorRangeParamsFromSearch(searchParams: Record<string, SearchParamValue>): VisitorRangeParams {
  const first = (value: SearchParamValue) => (Array.isArray(value) ? value[0] : value);
  return { range: first(searchParams.range), from: first(searchParams.from), to: first(searchParams.to) };
}

export interface ResolvedVisitorRange {
  range: VisitorRange;
  /** Jakarta calendar dates, inclusive. */
  fromDate: string;
  toDate: string;
  days: number;
  /** The comparison period: the same number of days right before `fromDate`. */
  previousFromDate: string;
  previousToDate: string;
  /** `?range=custom` was asked for (valid or not): the date form stays open. */
  customRequested: boolean;
  /** Dates were sent with it but did not make a valid range, so the default is on screen. */
  customInvalid: boolean;
}

function span(range: VisitorRange, fromDate: string, toDate: string, flags: Pick<ResolvedVisitorRange, "customRequested" | "customInvalid">): ResolvedVisitorRange {
  const days = calendarDaysBetween(fromDate, toDate) + 1;
  return {
    range,
    fromDate,
    toDate,
    days,
    previousFromDate: addCalendarDays(fromDate, -days),
    previousToDate: addCalendarDays(fromDate, -1),
    ...flags,
  };
}

/** The custom range when valid: real dates, `from <= to <= today`, at most 366 days. */
function customRange(params: VisitorRangeParams, today: string): { from: string; to: string } | null {
  const { from, to } = params;
  if (!isCalendarDate(from) || !isCalendarDate(to)) return null;
  const days = calendarDaysBetween(from, to) + 1;
  return days >= 1 && days <= MAX_CUSTOM_RANGE_DAYS && calendarDaysBetween(to, today) >= 0 ? { from, to } : null;
}

export function resolveVisitorRange(params: VisitorRangeParams, now: Date = new Date()): ResolvedVisitorRange {
  const today = jakartaDate(now);
  const requested = VISITOR_RANGES.find((range) => range === params.range) ?? DEFAULT_VISITOR_RANGE;
  const none = { customRequested: false, customInvalid: false };
  switch (requested) {
    case "today":
      return span("today", today, today, none);
    case "30d":
      return span("30d", addCalendarDays(today, -29), today, none);
    case "custom": {
      const custom = customRange(params, today);
      if (custom) return span("custom", custom.from, custom.to, { customRequested: true, customInvalid: false });
      return span(DEFAULT_VISITOR_RANGE, addCalendarDays(today, -6), today, { customRequested: true, customInvalid: params.from !== undefined || params.to !== undefined });
    }
    case "7d":
      return span("7d", addCalendarDays(today, -6), today, none);
  }
}

/** Every Jakarta date of an inclusive range, in order. */
export function eachDay(fromDate: string, toDate: string): string[] {
  const days: string[] = [];
  for (let day = fromDate; day <= toDate; day = addCalendarDays(day, 1)) days.push(day);
  return days;
}
