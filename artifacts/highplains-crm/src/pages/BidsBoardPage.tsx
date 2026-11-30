import { OpportunityBoard } from "@/components/OpportunityBoard";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

export const STAGE_KEYS = ["new", "reviewing", "walk", "proposal", "submitted", "awarded"] as const;

export default function BidsBoardPage() {
  const { t } = useTranslation();
  useEffect(() => {
    document.title = `${t("bids.title")} | High Plains Property Maintenance`;
    return () => { document.title = "High Plains Property Maintenance"; };
  }, [t]);
  return <OpportunityBoard board="bids" stages={STAGE_KEYS} />;
}
