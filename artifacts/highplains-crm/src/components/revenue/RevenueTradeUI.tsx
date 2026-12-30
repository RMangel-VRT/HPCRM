import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import {
  Droplet, FileText, FlaskConical, Hammer, Layers, Mountain, Package, Receipt, Scissors, Snowflake, Truck,
} from "lucide-react";
import {
  POSTING_KEYS,
  POSTING_KEY_META,
  REVENUE_TRADES,
  REVENUE_TYPES,
  type PostingKey,
  type RevenueTrade,
  type RevenueType,
} from "@shared/estimateSetup";
import { SelectGroup, SelectItem, SelectLabel } from "@/components/ui/select";
import { cn } from "@/lib/utils";

type IconComp = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

export const TRADE_ICON: Record<RevenueTrade, IconComp> = {
  maintenance: Scissors,
  chemical: FlaskConical,
  snow: Snowflake,
  landscape: Mountain,
  irrigation: Droplet,
  fees: Receipt,
};

export const TYPE_ICON: Record<RevenueType, IconComp> = {
  contract: FileText,
  labor: Hammer,
  materials: Package,
  equipment: Truck,
  all_in: Layers,
  fee: Receipt,
};

export function tradeColorVar(trade: RevenueTrade): string {
  return `var(--trade-${trade})`;
}

/** Sorts posting keys in canonical trade × type grid order. */
export function compareGridOrder(a: PostingKey, b: PostingKey): number {
  const ma = POSTING_KEY_META[a];
  const mb = POSTING_KEY_META[b];
  const td = REVENUE_TRADES.indexOf(ma.trade) - REVENUE_TRADES.indexOf(mb.trade);
  if (td !== 0) return td;
  const ty = REVENUE_TYPES.indexOf(ma.type) - REVENUE_TYPES.indexOf(mb.type);
  if (ty !== 0) return ty;
  return POSTING_KEYS.indexOf(a) - POSTING_KEYS.indexOf(b);
}

/** Groups posting keys by trade in REVENUE_TRADES order, preserving grid order inside each group. */
export function groupPostingKeysByTrade<K extends PostingKey>(
  keys: readonly K[],
): Array<{ trade: RevenueTrade; keys: K[] }> {
  const byTrade = new Map<RevenueTrade, K[]>();
  const sorted = [...keys].sort(compareGridOrder);
  for (const key of sorted) {
    const trade = POSTING_KEY_META[key].trade;
    const list = byTrade.get(trade) ?? [];
    list.push(key);
    byTrade.set(trade, list);
  }
  return REVENUE_TRADES
    .filter((trade) => (byTrade.get(trade)?.length ?? 0) > 0)
    .map((trade) => ({ trade, keys: byTrade.get(trade)! }));
}

export function TradeChip({
  trade,
  size = "xs",
  className,
}: {
  trade: RevenueTrade;
  size?: "xs" | "sm";
  className?: string;
}) {
  const { t } = useTranslation();
  const Icon = TRADE_ICON[trade];
  const colorVar = tradeColorVar(trade);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border font-semibold leading-none",
        size === "xs" ? "gap-1 px-1.5 py-0.5 text-[10.5px]" : "gap-1.5 px-2.5 py-1 text-xs",
        className,
      )}
      style={{
        color: colorVar,
        backgroundColor: `color-mix(in srgb, ${colorVar} 12%, transparent)`,
        borderColor: `color-mix(in srgb, ${colorVar} 30%, transparent)`,
      }}
      data-trade={trade}
    >
      <Icon aria-hidden className={size === "xs" ? "h-2.5 w-2.5 shrink-0" : "h-3.5 w-3.5 shrink-0"} />
      <span>{t(`qboSetup.trade.${trade}`)}</span>
    </span>
  );
}

export function TypeIcon({
  type,
  className,
}: {
  type: RevenueType;
  className?: string;
}) {
  const Icon = TYPE_ICON[type];
  return <Icon aria-hidden className={cn("h-3.5 w-3.5 shrink-0", className)} />;
}

/** Radix SelectContent items grouped by trade in trade order with RC1 trade chips and type icons. */
export function TradeGroupedSelectItems<K extends PostingKey>({
  keys,
  labelFor,
}: {
  keys: readonly K[];
  labelFor?: (key: K) => string;
}) {
  const { t } = useTranslation();
  const groups = groupPostingKeysByTrade(keys);
  return (
    <>
      {groups.map(({ trade, keys: groupKeys }) => (
        <SelectGroup key={trade}>
          <SelectLabel className="pl-2 py-1">
            <TradeChip trade={trade} size="xs" />
          </SelectLabel>
          {groupKeys.map((key) => {
            const meta = POSTING_KEY_META[key];
            const label = labelFor ? labelFor(key) : t(`qboSetup.umbrella.${key}`);
            return (
              <SelectItem key={key} value={key} data-testid={`option-posting-${key}`}>
                <span className="inline-flex items-center gap-1.5">
                  <TypeIcon type={meta.type} className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>{label}</span>
                </span>
              </SelectItem>
            );
          })}
        </SelectGroup>
      ))}
    </>
  );
}
