import { useEffect } from "react";
import { useAuth } from "@/hooks/use-auth";
import { recordRecentItem } from "@/lib/last-viewed-customer";
import type { SearchType } from "../../../../lib/db/src/globalSearch";

/** Remembers a record for header search once its page has loaded it. */
export function useRecordRecent(type: SearchType, id: string | null | undefined) {
  const companyId = useAuth().user?.activeCompanyId;
  useEffect(() => { if (id) recordRecentItem(companyId, type, id); }, [companyId, type, id]);
}
