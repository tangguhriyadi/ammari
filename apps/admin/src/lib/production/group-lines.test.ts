import { describe, expect, it } from "vitest";
import { compareSizes, groupLinesByProduct, sizeLabel } from "./group-lines";

function line(productId: string, colorName: string, size: string, colorHex: string | null = "#000000") {
  return { id: `${productId}-${colorName}-${size}`, productId, productName: `Produk ${productId}`, colorName, colorHex, size };
}

describe("compareSizes", () => {
  it("orders by the catalogue size order, not alphabetically", () => {
    expect(["XL", "S", "L", "XS", "M"].sort(compareSizes)).toEqual(["XS", "S", "M", "L", "XL"]);
  });

  it("puts ALLSIZE after the lettered sizes and unknown sizes last", () => {
    expect(["Z9", "ALLSIZE", "M", "A1"].sort(compareSizes)).toEqual(["M", "ALLSIZE", "A1", "Z9"]);
  });
});

describe("sizeLabel", () => {
  it("spells ALLSIZE as 'All Size'", () => {
    expect(sizeLabel("ALLSIZE")).toBe("All Size");
    expect(sizeLabel("M")).toBe("M");
  });
});

describe("groupLinesByProduct", () => {
  it("returns nothing for no lines", () => {
    expect(groupLinesByProduct([])).toEqual([]);
  });

  it("groups product -> colour -> size, keeping first-appearance order for products and colours", () => {
    const lines = [
      line("b", "Hitam", "L"),
      line("a", "Sage", "M"),
      line("b", "Hitam", "S"),
      line("b", "Putih", "M", "#FFFFFF"),
      line("a", "Sage", "S"),
    ];
    const groups = groupLinesByProduct(lines);
    expect(groups.map((group) => group.productId)).toEqual(["b", "a"]);
    const b = groups[0]!;
    expect(b.sizes).toEqual(["S", "M", "L"]);
    expect(b.colours.map((colour) => colour.colorName)).toEqual(["Hitam", "Putih"]);
    expect(b.lines).toHaveLength(3);
  });

  it("lines up every colour on the product's full size list, leaving gaps as undefined", () => {
    const groups = groupLinesByProduct([line("a", "Hitam", "S"), line("a", "Hitam", "L"), line("a", "Putih", "M", "#FFFFFF")]);
    const [hitam, putih] = groups[0]!.colours;
    expect(groups[0]!.sizes).toEqual(["S", "M", "L"]);
    expect(hitam!.cells.map((cell) => cell?.size)).toEqual(["S", undefined, "L"]);
    expect(putih!.cells.map((cell) => cell?.size)).toEqual([undefined, "M", undefined]);
  });

  it("treats the same colour name with a different hex as a separate row", () => {
    const groups = groupLinesByProduct([line("a", "Navy", "M", "#000080"), line("a", "Navy", "L", "#111166")]);
    expect(groups[0]!.colours).toHaveLength(2);
  });

  it("keeps the colour hex, including null", () => {
    const groups = groupLinesByProduct([line("a", "Sage", "M", null)]);
    expect(groups[0]!.colours[0]!.colorHex).toBeNull();
  });
});
