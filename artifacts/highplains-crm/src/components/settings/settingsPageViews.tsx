import { lazy, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  BellRing, Briefcase, Building2, CalendarDays, CalendarRange, ClipboardList, Database, FileSignature, FileText,
  FlaskConical, Gauge, HardHat, Inbox, Link2, ListChecks, Mail, Receipt, ToggleRight, Users,
} from "lucide-react";

/*
 * How each Settings page looks and what renders it. Roles, labels, order and
 * groups live only in lib/db/src/settingsPages.ts.
 */
const SettingsPage = lazy(() => import("@/pages/SettingsPage"));
const SubcontractorsPage = lazy(() => import("@/pages/SubcontractorsPage"));
const ServiceCalendarPage = lazy(() => import("@/pages/ServiceCalendarPage"));
const EmailWordingPage = lazy(() => import("@/pages/EmailWordingPage"));
const ChemicalNotificationTemplates = lazy(() => import("@/pages/ChemicalNotificationTemplates"));
const SharedMailboxesAndOversightPage = lazy(() => import("@/pages/SharedMailboxesAndOversightPage"));
const QboCustomerMapping = lazy(() => import("@/pages/QboCustomerMapping"));

/** readOnly comes from the registry edit table; pages hide write controls and disable inputs when it is true. */
export type SettingsPageView = { icon: LucideIcon; render: (key: string, readOnly: boolean) => ReactNode };

/** One component type for every SettingsPage section keeps its state across section switches. */
const section = (icon: LucideIcon): SettingsPageView => ({ icon, render: (key, readOnly) => <SettingsPage section={key} readOnly={readOnly} /> });
const standalone = (icon: LucideIcon, node: (readOnly: boolean) => ReactNode): SettingsPageView => ({ icon, render: (_key, readOnly) => node(readOnly) });

export const SETTINGS_PAGE_VIEWS: Readonly<Record<string, SettingsPageView>> = {
  company: section(Building2),
  documents: section(FileText),
  seasons: section(CalendarRange),
  benchmarks: section(Gauge),
  crews: section(Users),
  subcontractors: standalone(HardHat, readOnly => <SubcontractorsPage readOnly={readOnly} />),
  "property-management": section(Briefcase),
  "service-plans": section(ClipboardList),
  "work-item-templates": section(ListChecks),
  "chemical-products": section(FlaskConical),
  contracts: section(FileSignature),
  "service-calendar": standalone(CalendarDays, readOnly => <ServiceCalendarPage readOnly={readOnly} />),
  "email-wording": standalone(Mail, readOnly => <EmailWordingPage readOnly={readOnly} />),
  "notification-templates": standalone(BellRing, readOnly => <ChemicalNotificationTemplates readOnly={readOnly} />),
  "shared-mailboxes": standalone(Inbox, readOnly => <SharedMailboxesAndOversightPage readOnly={readOnly} />),
  billing: section(Receipt),
  "qbo-customers": standalone(Link2, readOnly => <QboCustomerMapping readOnly={readOnly} />),
  features: section(ToggleRight),
  database: section(Database),
};
