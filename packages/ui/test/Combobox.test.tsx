// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Combobox, type ComboboxOption } from "../src/components/Combobox";
import { filterOptions } from "../src/lib/filter-options";

const accounts: ComboboxOption[] = [
  { value: "1-1201", label: "1-1201 Bank BCA", code: "1-1201", name: "Bank BCA" },
  { value: "1-1301", label: "1-1301 Kas Kecil", code: "1-1301", name: "Kas Kecil" },
  { value: "6-2101", label: "6-2101 Beban Riset Produk", code: "6-2101", name: "Beban Riset Produk" },
  { value: "6-9999", label: "6-9999 Beban Dikunci", code: "6-9999", name: "Beban Dikunci", disabled: true },
];

describe("filterOptions", () => {
  test("matches by code, anywhere, case-insensitively", () => {
    expect(filterOptions(accounts, "1-12").map((o) => o.value)).toEqual(["1-1201"]);
    expect(filterOptions(accounts, "1201").map((o) => o.value)).toEqual(["1-1201"]);
  });
  test("matches by name", () => {
    expect(filterOptions(accounts, "BANK").map((o) => o.value)).toEqual(["1-1201"]);
  });
  test("every word must match", () => {
    expect(filterOptions(accounts, "beban riset").map((o) => o.value)).toEqual(["6-2101"]);
    expect(filterOptions(accounts, "beban bank")).toEqual([]);
  });
  test("no match gives an empty list; empty query keeps all", () => {
    expect(filterOptions(accounts, "zzz")).toEqual([]);
    expect(filterOptions(accounts, "  ")).toHaveLength(4);
  });
});

describe("Combobox", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup(onValueChange = vi.fn()) {
    render(
      <form>
        <label htmlFor="acc">Akun</label>
        <Combobox id="acc" name="account" options={accounts} emptyLabel="Pilih akun" noResultsLabel="Akun tidak ditemukan" onValueChange={onValueChange} />
      </form>,
    );
    return { onValueChange, input: screen.getByRole("combobox", { name: "Akun" }) };
  }

  test("is a labelled combobox that opens on focus", async () => {
    const user = userEvent.setup();
    const { input } = setup();
    expect(input).toHaveAttribute("aria-expanded", "false");
    await user.click(input);
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-controls", screen.getByRole("listbox").id);
  });

  test("typing filters, Enter selects the first match, and the value is submitted", async () => {
    const user = userEvent.setup();
    const { input, onValueChange } = setup();
    await user.click(input);
    await user.keyboard("beban");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    await user.keyboard("{Enter}");
    expect(onValueChange).toHaveBeenCalledWith("6-2101");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveValue("6-2101 Beban Riset Produk");
    expect(document.querySelector<HTMLInputElement>('input[name="account"]')?.value).toBe("6-2101");
  });

  test("aria-activedescendant follows the arrow keys; Escape closes and keeps the old value", async () => {
    const user = userEvent.setup();
    const { input, onValueChange } = setup();
    await user.click(input);
    const options = screen.getAllByRole("option");
    expect(input).toHaveAttribute("aria-activedescendant", options[0]!.id);
    await user.keyboard("{ArrowDown}");
    expect(input).toHaveAttribute("aria-activedescendant", options[1]!.id);
    await user.keyboard("{Escape}");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveFocus();
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test("shows the empty message when nothing matches", async () => {
    const user = userEvent.setup();
    const { input } = setup();
    await user.click(input);
    await user.keyboard("zzz");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("Akun tidak ditemukan")).toBeVisible();
  });

  test("reopening starts on the chosen option", async () => {
    const user = userEvent.setup();
    const { input, onValueChange } = setup();
    await user.click(input);
    await user.keyboard("{ArrowDown}{Enter}"); // Pilih akun is first; ArrowDown -> 1-1201
    expect(onValueChange).toHaveBeenLastCalledWith("1-1201");
    await user.click(input);
    await user.keyboard("{Enter}"); // active starts on the chosen one
    expect(onValueChange).toHaveBeenLastCalledWith("1-1201");
  });

  test("arrow keys skip a disabled option and a disabled option cannot be picked", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const items: ComboboxOption[] = [
      { value: "a", label: "A satu" },
      { value: "b", label: "B dua", disabled: true },
      { value: "c", label: "C tiga" },
    ];
    render(
      <>
        <label htmlFor="x">Pilih</label>
        <Combobox id="x" options={items} onValueChange={onValueChange} />
      </>,
    );
    const input = screen.getByRole("combobox", { name: "Pilih" });
    await user.click(input);
    const rows = screen.getAllByRole("option");
    expect(input).toHaveAttribute("aria-activedescendant", rows[0]!.id);
    await user.keyboard("{ArrowDown}");
    expect(input).toHaveAttribute("aria-activedescendant", rows[2]!.id);
    await user.keyboard("{ArrowUp}");
    expect(input).toHaveAttribute("aria-activedescendant", rows[0]!.id);
    await user.pointer({ keys: "[MouseLeft>]", target: rows[1]! });
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test("a value missing from the options is still shown, not blanked", () => {
    render(<Combobox id="y" options={accounts} value="9-9999" />);
    expect(screen.getByRole("combobox")).toHaveValue("9-9999");
  });

  test("tabbing away with exactly one enabled match commits it; re-tabbing on the chosen one changes nothing", async () => {
    const user = userEvent.setup();
    const { input, onValueChange } = setup();
    await user.click(input);
    await user.keyboard("beban riset");
    await user.tab();
    expect(onValueChange).toHaveBeenCalledWith("6-2101");
    onValueChange.mockClear();
    await user.click(input);
    await user.keyboard("beban");
    await user.tab();
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test("the listbox is named by the field's label", async () => {
    const user = userEvent.setup();
    const { input } = setup();
    await user.click(input);
    expect(screen.getByRole("listbox", { name: "Akun" })).toBeVisible();
    expect(screen.getByText("Akun").id).toBe("acc-label");
  });

  test("a label rendered after the field still names the listbox when it opens", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Combobox id="late" options={accounts} emptyLabel="Pilih akun" />);
    rerender(
      <>
        <label htmlFor="late">Akun baris 1</label>
        <Combobox id="late" options={accounts} emptyLabel="Pilih akun" />
      </>,
    );
    await user.click(screen.getByRole("combobox", { name: "Akun baris 1" }));
    expect(screen.getByRole("listbox", { name: "Akun baris 1" })).toBeVisible();
  });

  test("opens upward when a clipping <dialog> leaves no room below, and downward when it does", async () => {
    const user = userEvent.setup();
    render(
      <dialog open>
        <label htmlFor="disposal-cash">Uang masuk ke</label>
        <Combobox id="disposal-cash" options={accounts} emptyLabel="Pilih akun" />
      </dialog>,
    );
    const input = screen.getByRole("combobox", { name: "Uang masuk ke" });
    const dialog = document.querySelector("dialog")!;
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 300, width: 300, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(240);
    const dialogBottom = vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(rect(150, 500));
    vi.spyOn(input, "getBoundingClientRect").mockReturnValue(rect(400, 444));

    await user.click(input);
    const listbox = screen.getByRole("listbox", { name: "Uang masuk ke" });
    expect(listbox).toHaveAttribute("data-placement", "above");
    expect(listbox).toHaveClass("bottom-full", "mb-1", "max-h-60");

    await user.keyboard("{Escape}");
    dialogBottom.mockReturnValue(rect(150, 800));
    await user.keyboard("{ArrowDown}");
    expect(listbox).toHaveAttribute("data-placement", "below");
    expect(listbox).toHaveClass("top-full", "mt-1", "max-h-60");
  });
});
