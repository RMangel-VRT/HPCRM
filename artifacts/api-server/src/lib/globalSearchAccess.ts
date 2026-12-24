import { mayFind, searchAccessFor, type SearchAccess } from "../../../../lib/db/src/globalSearch";
import type { UserWithContext } from "../auth";
import { canSeeBilling } from "./billing";

/** The one server rule for header search, used by search, recent items and preview. */
export const searchAccess = (user: Pick<UserWithContext, "activeRole" | "activeTags">, invoiceCenterEnabled: boolean): SearchAccess =>
  searchAccessFor(user.activeRole, canSeeBilling(user), invoiceCenterEnabled);
export { mayFind, type SearchAccess };
