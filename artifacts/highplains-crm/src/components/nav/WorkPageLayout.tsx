import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/use-auth";
import { SectionRail, SectionRailLayout } from "./SectionRail";
import { workPage, workViewsFor } from "./workNav";
import { plantRailKey } from "./estimatesRail";
import { ProjectCenterRail } from "./projectCenterRail";
import { SnowRail } from "@/components/snow/SnowRail";
import { snowRailKey } from "@/lib/snow";
import { EquipmentRail } from "@/components/equipment/EquipmentRail";
import { equipmentRailKey } from "@/lib/shop";

/** Route-family shell; details are deliberately excluded by workPage. */
export function WorkPageLayout({ path, children }: { path: string; children: ReactNode }) {
  const { user } = useAuth();
  const { t } = useTranslation();
  const plantKey = plantRailKey(path);
  if (plantKey && ["admin", "office"].includes(user?.accessRole ?? "")) {
    return <SectionRailLayout rail={<ProjectCenterRail activeKey={plantKey} />}>{children}</SectionRailLayout>;
  }
  const snowKey = snowRailKey(path);
  if (snowKey) return <SectionRailLayout rail={<SnowRail activeKey={snowKey} />}>{children}</SectionRailLayout>;
  const equipmentKey = equipmentRailKey(path);
  if (equipmentKey) return <SectionRailLayout rail={<EquipmentRail activeKey={equipmentKey} />}>{children}</SectionRailLayout>;
  const page = workPage(path);
  if (!page) return <>{children}</>;
  const items = workViewsFor(page.family, user?.activeRole).map(item => ({
    ...item, label: t(item.labelKey),
  }));
  const titleKey = { tickets: "nav.tickets", maps: "nav.maps", campaigns: "nav.campaigns" }[page.family];
  const title = t(titleKey);
  return (
    <SectionRailLayout fullHeight={page.family === "maps"} rail={items.length > 1
      ? <SectionRail title={title} ariaLabel={title} activeKey={page.activeKey} sections={[{ items }]} />
      : null}>
      {children}
    </SectionRailLayout>
  );
}
