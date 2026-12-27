import type { CSSProperties, ReactNode } from "react";
import { Bike, Car, Hammer, Package, Scissors, Settings2, Truck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { Dot } from "@/components/equipment/shopBits";
import { Card } from "@/components/ui/card";
import { daysUntil, SHOP_PATHS, useShopText } from "@/lib/shop";

const ICONS: Record<string, typeof Truck> = {
  truck: Truck, mower: Scissors, trailer: Package, skid_steer: Hammer, atv_utv: Bike, specialty: Settings2, other_vehicle: Car,
};
export const typeIcon = (type: string) => ICONS[type] ?? Truck;

/** A unit's name is the truck ID its crew uses: shown first, the vehicle underneath. */
export function UnitName({ id, name, description, type, photo }: {
  id: string; name: string; description: string; type: string; photo?: string | null;
}) {
  const Icon = typeIcon(type);
  return (
    <div className="flex min-w-0 items-center gap-3">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
        {photo ? <img src={photo} alt="" className="h-full w-full object-cover" />
          : <Icon className="h-5 w-5 text-muted-foreground" />}
      </div>
      <div className="min-w-0">
        <Link href={SHOP_PATHS.unit(id)} className="break-words font-semibold hover:underline" data-testid={`link-equipment-${id}`}>{name}</Link>
        {description && <div className="break-words text-xs text-muted-foreground">{description}</div>}
      </div>
    </div>
  );
}

export const Muted = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>;

/** A date that expires: a coloured dot with a label, the calendar day as stored. */
export function Expiry({ date, empty, testId }: { date: string | null; empty?: string; testId?: string }) {
  const { t } = useTranslation();
  const { day } = useShopText();
  if (!date) return <Muted>{empty ?? t("eqo.notSet")}</Muted>;
  const days = daysUntil(date);
  if (days < 0) return <Dot tone="danger" testId={testId}>{t("eqo.expiry.expired", { date: day(date) })}</Dot>;
  if (days <= 60) return <Dot tone="warning" testId={testId}>{day(date)} · {t("eqo.expiry.left", { count: days })}</Dot>;
  return <Dot tone="success" testId={testId}>{day(date)}</Dot>;
}

/** Where the stacks become a table: `xl` for tables too wide for a small laptop. */
const TABLE_AT = {
  md: {
    head: "hidden gap-3 p-3 text-sm font-medium text-muted-foreground md:grid md:[grid-template-columns:var(--cols)]",
    row: "grid gap-1.5 p-3 text-sm md:items-center md:gap-3 md:[grid-template-columns:var(--cols)]",
    cell: "flex min-w-0 items-center justify-between gap-3 md:block",
    label: "text-muted-foreground md:hidden",
  },
  xl: {
    head: "hidden gap-3 p-3 text-sm font-medium text-muted-foreground xl:grid xl:[grid-template-columns:var(--cols)]",
    row: "grid gap-1.5 p-3 text-sm xl:items-center xl:gap-3 xl:[grid-template-columns:var(--cols)]",
    cell: "flex min-w-0 items-center justify-between gap-3 xl:block",
    label: "text-muted-foreground xl:hidden",
  },
};

/**
 * A table on wide screens and labelled stacks on a phone, so the page never
 * scrolls sideways.
 */
export function Rows({ columns, template, rows, empty, tableAt = "md" }: {
  columns: string[]; template: string; empty: string; tableAt?: keyof typeof TABLE_AT;
  rows: { key: string; testId?: string; cells: ReactNode[] }[];
}) {
  const style = { "--cols": template } as CSSProperties;
  const layout = TABLE_AT[tableAt];
  return (
    <Card className="divide-y" style={style}>
      <div className={layout.head}>
        {columns.map((column, i) => <div key={i}>{column}</div>)}
      </div>
      {rows.map(row => (
        <div key={row.key} data-testid={row.testId} className={layout.row}>
          {row.cells.map((cell, i) => (
            <div key={i} className={i === 0 || !columns[i] ? "min-w-0" : layout.cell}>
              {i > 0 && columns[i] && <span className={layout.label}>{columns[i]}</span>}
              <div className="min-w-0 break-words">{cell}</div>
            </div>
          ))}
        </div>
      ))}
      {!rows.length && <p className="p-3 text-sm text-muted-foreground">{empty}</p>}
    </Card>
  );
}

/** A card of label and value pairs, with its own button. */
export function FactCard({ title, action, facts, testId, children }: {
  title: string; action?: ReactNode; facts?: [string, ReactNode][]; testId?: string; children?: ReactNode;
}) {
  return (
    <Card className="space-y-3 p-4" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {action}
      </div>
      {facts && (
        <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1.5 text-sm">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {children}
    </Card>
  );
}
