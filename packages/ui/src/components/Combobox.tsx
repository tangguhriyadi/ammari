"use client";

import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "../lib/cn";
import { mergeDescribedBy } from "../lib/describedby";
import { filterOptions, type SearchableOption } from "../lib/filter-options";
import { choosePopupPlacement, type PopupPlacement, visibleBounds } from "../lib/popup-placement";
import { FieldError } from "./field-error";

export interface ComboboxOption extends SearchableOption {
  /** Shown first, muted, in tabular-nums (an account code). `label` stays the searchable text. */
  code?: string;
  name?: string;
}

export interface ComboboxProps {
  /** Put the same id on the `<Label htmlFor>`; it lands on the input. */
  id: string;
  options: readonly ComboboxOption[];
  /** Controlled value; omit it (with `defaultValue`) for an uncontrolled field in a plain form. */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Submitted as a hidden input with this name (the visible input has no name). */
  name?: string;
  /** The "nothing chosen" row, value "": e.g. "Pilih akun". Always offered when the query is empty. */
  emptyLabel?: string;
  error?: string;
  disabled?: boolean;
  required?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  noResultsLabel?: string;
  "aria-describedby"?: string;
  className?: string;
}

const EMPTY_VALUE = "";
/** The list's mt-1 / mb-1, in px. */
const LIST_GAP = 4;

/** A searchable single-select (WAI-ARIA combobox with a listbox popup). Type to filter, arrows
 * move, Enter selects, Escape closes. The input stays focused throughout, so focus never leaves
 * the field; options use mousedown so a tap doesn't blur it first. */
export function Combobox({
  id,
  options,
  value: controlledValue,
  defaultValue = EMPTY_VALUE,
  onValueChange,
  name,
  emptyLabel,
  error,
  disabled,
  required,
  autoFocus,
  placeholder,
  noResultsLabel = "Tidak ditemukan",
  "aria-describedby": describedBy,
  className,
}: ComboboxProps) {
  const listId = useId();
  const errorId = `${id}-error`;
  const [innerValue, setInnerValue] = useState(defaultValue);
  const value = controlledValue ?? innerValue;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null); // null = not typing: show the chosen label
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [placement, setPlacement] = useState<PopupPlacement>("below");
  const [labelId, setLabelId] = useState<string | undefined>(undefined);

  const selected = options.find((option) => option.value === value);
  const shown = useMemo(() => {
    const rows: ComboboxOption[] = filterOptions(options, query ?? "");
    const showEmpty = emptyLabel !== undefined && (query ?? "").trim() === "";
    return showEmpty ? [{ value: EMPTY_VALUE, label: emptyLabel }, ...rows] : rows;
  }, [options, query, emptyLabel]);

  const optionId = (index: number) => `${listId}-opt-${index}`;
  const activeOption = open ? shown[activeIndex] : undefined;

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector(`[id="${optionId(activeIndex)}"]`)?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeIndex]);

  // Each time the list opens: name it by the field's own <label for={id}> (callers render
  // <Label htmlFor={id}>), looked up now so a label rendered or replaced after mount still counts (a
  // label without an id gets one derived from the field's); and open it upward when it would be cut
  // off below, by the viewport (or an on-screen keyboard) or by a clipping container such as a
  // <dialog>. Measured before paint, and again on resize and on any scroll outside the list itself.
  useLayoutEffect(() => {
    if (!open) return;
    const label = inputRef.current?.labels?.[0];
    if (label && !label.id) label.id = `${id}-label`;
    setLabelId(label?.id || undefined);

    function place(event?: Event) {
      if (event && listRef.current?.contains(event.target as Node)) return;
      const input = inputRef.current;
      const list = listRef.current;
      if (!input || !list) return;
      setPlacement(choosePopupPlacement(input.getBoundingClientRect(), list.offsetHeight, visibleBounds(input), LIST_GAP));
    }
    place();
    const viewport = window.visualViewport;
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    viewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
    };
  }, [open, shown.length, id]);

  function firstEnabled(from: number, step: 1 | -1): number {
    for (let index = from; index >= 0 && index < shown.length; index += step) {
      if (!shown[index]?.disabled) return index;
    }
    return -1;
  }

  function openList() {
    if (open) return;
    const at = shown.findIndex((option) => option.value === value && !option.disabled);
    setActiveIndex(at >= 0 ? at : Math.max(firstEnabled(0, 1), 0));
    setOpen(true);
  }

  function close() {
    setOpen(false);
    setQuery(null);
  }

  /** Tab / tapping away: a query with exactly one enabled match is taken (typing "1-1201" and
   * moving on must not lose the account); anything else reverts to the chosen value. */
  function blurAway() {
    const typed = (query ?? "").trim();
    const matches = typed === "" ? [] : filterOptions(options, typed).filter((option) => !option.disabled);
    if (matches.length === 1 && matches[0]!.value !== value) commit(matches[0]);
    else close();
  }

  function commit(option: ComboboxOption | undefined) {
    if (!option || option.disabled) return;
    if (controlledValue === undefined) setInnerValue(option.value);
    onValueChange?.(option.value);
    close();
  }

  function move(step: 1 | -1) {
    if (!open) {
      openList();
      return;
    }
    const next = firstEnabled(activeIndex + step, step);
    if (next >= 0) setActiveIndex(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      move(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      move(-1);
    } else if (event.key === "Home" && open) {
      event.preventDefault();
      setActiveIndex(Math.max(firstEnabled(0, 1), 0));
    } else if (event.key === "End" && open) {
      event.preventDefault();
      setActiveIndex(Math.max(firstEnabled(shown.length - 1, -1), 0));
    } else if (event.key === "Enter" && open) {
      event.preventDefault(); // never submit the surrounding form while choosing
      commit(shown[activeIndex]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      // preventDefault on keydown also stops a native <dialog> from cancelling on this Escape
      close();
    }
  }

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="relative">
        {name !== undefined && !disabled && <input type="hidden" name={name} value={value} />}
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeOption ? optionId(activeIndex) : undefined}
          aria-invalid={Boolean(error)}
          aria-required={required || undefined}
          aria-describedby={mergeDescribedBy(describedBy, error ? errorId : undefined)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={autoFocus}
          disabled={disabled}
          placeholder={selected || query !== null ? undefined : (placeholder ?? emptyLabel)}
          value={query ?? selected?.label ?? value}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
            setOpen(true);
          }}
          onFocus={(event) => {
            event.target.select();
            openList();
          }}
          onClick={openList}
          onBlur={blurAway}
          onKeyDown={onKeyDown}
          className={cn(
            "min-h-11 w-full rounded-md border border-neutral-500 bg-white px-3 pr-9 text-base text-neutral-900",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:border-brand",
            "disabled:cursor-not-allowed disabled:bg-neutral-100 disabled:opacity-60",
            error && "border-danger-700 focus-visible:ring-danger-700",
          )}
        />
        <ChevronDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-neutral-600" />
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-labelledby={labelId}
          hidden={!open}
          data-placement={placement}
          // The scrollbar and padding are not options: keep focus in the input so the list stays open.
          onMouseDown={(event) => event.preventDefault()}
          className={cn(
            "absolute right-0 left-0 z-30 max-h-60",
            placement === "above" ? "bottom-full mb-1" : "top-full mt-1",
            "overflow-y-auto rounded-md border border-neutral-300 bg-white py-1 shadow-md md:right-auto md:w-max md:max-w-[min(32rem,calc(100vw-4rem))] md:min-w-full",
          )}
        >
          {shown.map((option, index) => (
            <li
              key={`${option.value}-${index}`}
              id={optionId(index)}
              role="option"
              aria-selected={option.value === value}
              aria-disabled={option.disabled || undefined}
              // mousedown, not click: the input must not blur (and close the list) before the pick.
              onMouseDown={(event) => {
                event.preventDefault();
                commit(option);
              }}
              onMouseMove={() => !option.disabled && setActiveIndex(index)}
              className={cn(
                "cursor-pointer px-3 py-2.5 text-base text-neutral-900",
                index === activeIndex && "bg-neutral-100",
                option.value === value && "font-medium",
                option.disabled && "cursor-not-allowed text-neutral-400",
              )}
            >
              {option.code ? (
                <>
                  <span className="tabular-nums text-neutral-600">{option.code}</span> {option.name}
                </>
              ) : (
                option.label
              )}
            </li>
          ))}
          {shown.length === 0 && (
            <li role="presentation" className="px-3 py-2.5 text-base text-neutral-600">
              {noResultsLabel}
            </li>
          )}
        </ul>
      </div>
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}
