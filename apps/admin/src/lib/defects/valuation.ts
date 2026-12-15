// Defect outflow valuation (docs/plans/suppliers-goods-receipt.md §4.2, §10 R1). The rule lives in
// @ammari/commerce so the sale of defect units through a manual order (D31) values its outflows exactly
// like a return or a release; this module only re-exports it for the admin callers.
export { lineOutflowValue, type LineDefectTotals } from "@ammari/commerce/defect-valuation";
