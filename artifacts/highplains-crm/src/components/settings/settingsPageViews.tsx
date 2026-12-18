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

export type SettingsPageView = { icon: LucideIcon; render: (key: string) => ReactNode };

/** One component type for every SettingsPage section keeps its state across section switches. */
const section = (icon: LucideIcon): SettingsPageView => ({ icon, render: key => <SettingsPage section={key} /> });
const standalone = (icon: LucideIcon, node: () => ReactNode): SettingsPageView => ({ icon, render: node });

export const SETTINGS_PAGE_VIEWS: Readonly<Record<string, SettingsPageView>> = {
  company: section(Building2),
  documents: section(FileText),
  seasons: section(CalendarRange),
  benchmarks: section(Gauge),
  crews: section(Users),
  subcontractors: standalone(HardHat, () => <SubcontractorsPage />),
  "property-management": section(Briefcase),
  "service-plans": section(ClipboardList),
  "work-item-templates": section(ListChecks),
  "chemical-products": section(FlaskConical),
  contracts: section(FileSignature),
  "service-calendar": standalone(CalendarDays, () => <ServiceCalendarPage />),
  "email-wording": standalone(Mail, () => <EmailWordingPage />),
  "notification-templates": standalone(BellRing, () => <ChemicalNotificationTemplates />),
  "shared-mailboxes": standalone(Inbox, () => <SharedMailboxesAndOversightPage />),
  billing: section(Receipt),
  "qbo-customers": standalone(Link2, () => <QboCustomerMapping />),
  features: section(ToggleRight),
  database: section(Database),
};
