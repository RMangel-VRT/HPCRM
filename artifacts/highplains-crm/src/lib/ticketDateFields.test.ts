import { describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import {
  dateDistanceWarningDays,
  formatTicketDateField,
  parseFlexibleCalendarDate,
} from "./ticketDateFields";
import { invalidateTicketStatusChange } from "./schedulingStatus";

describe("ticketDateFields", () => {
  it("parses canonical yyyy-mm-dd and legacy US m/d/yyyy strings", () => {
    expect(parseFlexibleCalendarDate("2026-12-06")).toBe("2026-12-06");
    expect(parseFlexibleCalendarDate("12/6/2027")).toBe("2027-12-06");
    expect(parseFlexibleCalendarDate("01/05/2026")).toBe("2026-01-05");
  });

  it("returns null for unparseable legacy text or impossible dates", () => {
    expect(parseFlexibleCalendarDate("next Tuesday")).toBeNull();
    expect(parseFlexibleCalendarDate("2026-02-30")).toBeNull();
    expect(parseFlexibleCalendarDate("")).toBeNull();
    expect(parseFlexibleCalendarDate(null)).toBeNull();
  });

  it("formats calendar dates without UTC day-shifting and leaves legacy text intact", () => {
    expect(formatTicketDateField("2026-12-06")).toBe("Dec 6, 2026");
    expect(formatTicketDateField("12/6/2027")).toBe("Dec 6, 2027");
    expect(formatTicketDateField("next Tuesday")).toBe("next Tuesday");
  });

  it("returns warning days only when more than 60 calendar days from Colorado today", () => {
    // 2026-12-08 02:00 UTC is still 2026-12-07 in America/Denver (MST, UTC-7)
    const denverEvening = new Date("2026-12-08T02:00:00Z");
    expect(dateDistanceWarningDays("2026-12-07", denverEvening)).toBeNull();
    expect(dateDistanceWarningDays("2027-02-05", denverEvening)).toBeNull(); // 60 days
    expect(dateDistanceWarningDays("2027-02-06", denverEvening)).toBe(61);
    expect(dateDistanceWarningDays("2027-12-06", denverEvening)).toBe(364);
    expect(dateDistanceWarningDays("2026-10-07", denverEvening)).toBe(61);
  });
});

describe("invalidateTicketStatusChange", () => {
  it("refetches only ticket details (and visits when scheduling touched) while marking broad queries stale with refetchType: none", () => {
    const invalidateQueries = vi.fn();
    const client = { invalidateQueries } as unknown as QueryClient;

    invalidateTicketStatusChange(client, "t-1", {
      customerId: "c-1",
      touchedScheduling: false,
    });

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["/api/tickets", "t-1", "details"] });
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ["/api/tickets", "t-1", "visits"] });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["/api/tickets"],
      exact: true,
      refetchType: "none",
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["/api/tickets/my"],
      refetchType: "none",
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["/api/dashboard/sections"],
      refetchType: "none",
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["/api/dashboard/pulse"],
      refetchType: "none",
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["/api/scheduling-status"],
      refetchType: "none",
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["/api/pending-invoices"],
      refetchType: "none",
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["/api/customers", "c-1", "tickets"],
      refetchType: "none",
    });

    invalidateQueries.mockClear();
    invalidateTicketStatusChange(client, "t-1", {
      customerId: "c-1",
      touchedScheduling: true,
    });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["/api/tickets", "t-1", "visits"] });
  });
});
