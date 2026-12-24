/** The one season that stands for an agreement in the Contract Center list and in search. Browser-safe. */
export const representativeSeason = <T>(item: { current?: T | null; latest?: T | null; renewalDraft?: T | null }): T | null =>
  item.current ?? item.latest ?? item.renewalDraft ?? null;
