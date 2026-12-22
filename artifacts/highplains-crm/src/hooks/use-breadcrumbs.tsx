import { createContext, useContext, useState, useEffect, useRef, ReactNode } from "react";

export interface BreadcrumbItem {
  label: string;
  href?: string;
}

interface BreadcrumbsContextType {
  items: BreadcrumbItem[];
  setItems: (items: BreadcrumbItem[]) => void;
}

type SetItems = (items: BreadcrumbItem[]) => void;

// Items and the setter live in separate contexts. Pages that only publish
// breadcrumbs must not re-render when the breadcrumbs change: a publisher that
// also subscribed to the items re-rendered after every publish, and any
// unstable value in its effect dependencies turned that into an endless
// publish → render loop (React #185 on every ticket detail page).
const BreadcrumbItemsContext = createContext<BreadcrumbItem[] | null>(null);
const BreadcrumbSetterContext = createContext<SetItems | null>(null);

export function BreadcrumbsProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<BreadcrumbItem[]>([]);

  return (
    <BreadcrumbSetterContext.Provider value={setItems}>
      <BreadcrumbItemsContext.Provider value={items}>
        {children}
      </BreadcrumbItemsContext.Provider>
    </BreadcrumbSetterContext.Provider>
  );
}

const NOOP_SET: SetItems = () => {};
const EMPTY: BreadcrumbItem[] = [];

export function useBreadcrumbs(): BreadcrumbsContextType {
  const items = useContext(BreadcrumbItemsContext);
  const setItems = useContext(BreadcrumbSetterContext);
  return { items: items ?? EMPTY, setItems: setItems ?? NOOP_SET };
}

/**
 * Publishes the page's breadcrumbs. Re-publishes only when the crumbs' content
 * changes, so callers may pass freshly built arrays. `deps` is accepted for
 * existing call sites but the content itself is the dependency.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function useSetBreadcrumbs(items: BreadcrumbItem[], _deps: unknown[] = []) {
  const setItems = useContext(BreadcrumbSetterContext) ?? NOOP_SET;
  const key = JSON.stringify(items.map(item => [item.label, item.href ?? null]));
  const latest = useRef(items);
  latest.current = items;

  useEffect(() => {
    setItems(latest.current);
    return () => setItems(EMPTY);
  }, [key, setItems]);
}
