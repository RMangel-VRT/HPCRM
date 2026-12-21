import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { fetchJson } from "@/lib/hardscapeCatalog";
import { REVENUE_GRID_API } from "@/lib/estimateSettings";
import {
  POSTING_KEYS,
  POSTING_KEY_META,
  type PostingKey,
  type RevenueTrade,
  type RevenueType,
} from "@shared/estimateSetup";

export interface RevenueGridItem {
  key: PostingKey;
  trade: RevenueTrade;
  type: RevenueType;
  label: string;
  isActive: boolean;
  qboItemName?: string | null;
}

export interface RevenueGridResponse {
  items: RevenueGridItem[];
}

const DEFAULT_ACTIVE_KEYS: ReadonlySet<string> = new Set(
  POSTING_KEYS.filter((k) => POSTING_KEY_META[k].defaultActive),
);

/**
 * Fetches `/api/revenue-grid` for any signed-in company user.
 * Before the query settles (or on error), falls back to the 10 existing default-active keys so
 * new cells stay hidden until explicitly switched on and existing flows never flicker.
 */
export function useRevenueGrid(companyIdOverride?: string | null) {
  const { user } = useAuth();
  const companyId = companyIdOverride ?? user?.activeCompanyId ?? "";

  const query = useQuery<RevenueGridResponse>({
    queryKey: [REVENUE_GRID_API, companyId, user?.id ?? "", user?.activeRole ?? ""],
    queryFn: ({ signal }) => fetchJson<RevenueGridResponse>(REVENUE_GRID_API, companyId, signal),
    enabled: !!companyId,
    staleTime: 30_000,
  });

  const activeSet = useMemo<ReadonlySet<string>>(() => {
    const items = query.data?.items;
    if (!items || !Array.isArray(items) || items.length === 0) return DEFAULT_ACTIVE_KEYS;
    return new Set(items.filter((i) => i.isActive).map((i) => i.key));
  }, [query.data]);

  const itemByKey = useMemo<ReadonlyMap<string, RevenueGridItem>>(() => {
    const items = query.data?.items;
    if (!items || !Array.isArray(items)) return new Map();
    return new Map(items.map((i) => [i.key, i]));
  }, [query.data]);

  return {
    items: query.data?.items ?? [],
    activeSet,
    itemByKey,
    hasData: (query.data?.items?.length ?? 0) > 0,
    isLoading: query.isLoading,
    isError: query.isError,
  };
}

/**
 * Filters a candidate list of posting keys to active cells only, while always preserving an
 * already-saved value (`currentValue`) so existing rows never lose or silently change their key.
 */
export function activePostingOptions<K extends PostingKey>(
  keys: readonly K[],
  activeSet: ReadonlySet<string>,
  currentValue?: string | null,
): K[] {
  return keys.filter((k) => activeSet.has(k) || (!!currentValue && k === currentValue));
}
