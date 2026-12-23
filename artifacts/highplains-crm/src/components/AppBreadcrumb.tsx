import { Link, useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { useBreadcrumbs } from "@/hooks/use-breadcrumbs";
import { useAuth } from "@/hooks/use-auth";
import { pageNameKey } from "@/lib/pageName";
import type { NavUser } from "@/components/nav/navConfig";
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Home } from "lucide-react";

/** Shown when the page publishes no breadcrumbs, so the bar is never blank. */
function PageName() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [location] = useLocation();
  const key = pageNameKey(location, (user as NavUser | null) ?? null);
  return (
    <h1 className="truncate text-base font-semibold" data-testid="text-header-page-name">{t(key)}</h1>
  );
}

/** Page name or breadcrumbs, rendered inside the header bar. */
export default function AppBreadcrumb() {
  const { items } = useBreadcrumbs();

  if (items.length === 0) return <PageName />;

  return (
    <Breadcrumb className="min-w-0" data-testid="header-breadcrumbs">
      <BreadcrumbList className="flex-nowrap overflow-hidden">
        <BreadcrumbItem className="shrink-0">
          <BreadcrumbLink asChild>
            <Link href="/dashboard" className="flex items-center gap-1">
              <Home className="h-3.5 w-3.5" />
              <span className="sr-only">Dashboard</span>
            </Link>
          </BreadcrumbLink>
        </BreadcrumbItem>
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          // On phones only the current page is shown; earlier crumbs return at sm.
          const hideOnPhone = isLast ? "min-w-0" : "hidden sm:inline-flex";
          return (
            <span key={index} className="contents">
              <BreadcrumbSeparator className={isLast ? "" : "hidden sm:block"} />
              <BreadcrumbItem className={hideOnPhone}>
                {isLast || !item.href ? (
                  <BreadcrumbPage className={`truncate ${isLast ? "font-semibold" : "max-w-[200px]"}`}>
                    {item.label}
                  </BreadcrumbPage>
                ) : (
                  <BreadcrumbLink asChild>
                    <Link href={item.href} className="max-w-[200px] truncate">
                      {item.label}
                    </Link>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </span>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
