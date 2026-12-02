/** Customer-facing snapshot labels only. Never change historical events or CRM names. */
export function invoiceContractNames(names: readonly string[]): string {
  return [...new Set(names.flatMap(name => name.split(";")).map(name =>
    name.trim().replace(/\s*·\s*(?:ours|theirs)\s*$/iu, "").trim())
    .filter(Boolean).map(name => /\bcontract$/iu.test(name) ? name : `${name} contract`))].join(" and ");
}
