import { describe, expect, it } from "vitest";
import { batchCellError, parseBatchQty } from "./receive-row";

describe("parseBatchQty", () => {
  it("reads blank and zero as 0", () => {
    expect(parseBatchQty("")).toBe(0);
    expect(parseBatchQty("  ")).toBe(0);
    expect(parseBatchQty("0")).toBe(0);
  });

  it("reads whole numbers and rejects decimals and junk", () => {
    expect(parseBatchQty("12")).toBe(12);
    expect(parseBatchQty("1.5")).toBeNull();
    expect(parseBatchQty("abc")).toBeNull();
  });
});

describe("batchCellError", () => {
  it("accepts good + defect up to what is left", () => {
    expect(batchCellError({ good: "3", defect: "1", outstanding: 4, noCap: false })).toBeNull();
  });

  it("flags more than what is left on a capped batch, marking only the inputs involved", () => {
    expect(batchCellError({ good: "5", defect: "", outstanding: 4, noCap: false })).toMatchObject({ good: true, defect: false });
    expect(batchCellError({ good: "3", defect: "2", outstanding: 4, noCap: false })).toMatchObject({ good: true, defect: true });
  });

  it("takes any quantity when the batch is costed on delivered pcs", () => {
    expect(batchCellError({ good: "9", defect: "9", outstanding: 4, noCap: true })).toBeNull();
  });

  it("still rejects a non-whole number on a no-cap batch", () => {
    expect(batchCellError({ good: "1.5", defect: "", outstanding: 4, noCap: true })).toMatchObject({ good: true });
    expect(batchCellError({ good: "1", defect: "x", outstanding: 4, noCap: true })).toMatchObject({ defect: true });
  });
});
