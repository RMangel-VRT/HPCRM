/** One work-location rule for the create snapshot, revision snapshot and draft
 * PDF preview. An explicit label always wins; a branch billing through its
 * parent is named when there is none. `fallbackAddress` is used only when the
 * invoice has neither a label nor details. */
export function invoiceWorkLocation(
  detail: { workLocationLabel?: string | null; workLocationDescription?: string | null },
  branchName: string | null, fallbackAddress: string,
) {
  const label = detail.workLocationLabel?.trim() || "", description = detail.workLocationDescription?.trim() || "";
  return { name: label || branchName || "", address: description || (!label ? fallbackAddress : "") };
}
