import { describe, expect, it } from "vitest";
import { DAYS, computeAdminStats, formatDuration, tally } from "@/lib/phoenix/analytics";
import { SOS_STATUSES } from "@/lib/phoenix/constants";
import type { Incident, SosAlert } from "@/lib/phoenix/constants";

// Local-time "now" so the tests are timezone independent.
const NOW = new Date(2026, 5, 15, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let seq = 0;
function alert(overrides: Partial<SosAlert> = {}): SosAlert {
  seq += 1;
  return {
    accuracy: null,
    address: null,
    contacts_notified: 0,
    created_at: new Date(NOW.getTime() - 2 * DAY).toISOString(),
    emergency_type: "GENERAL",
    id: `alert-${seq}`,
    latitude: null,
    longitude: null,
    message: null,
    resolution_notes: null,
    resolved_at: null,
    status: "ACTIVE",
    updated_at: NOW.toISOString(),
    user_id: "user-1",
    ...overrides,
  };
}

function incident(overrides: Partial<Incident> = {}): Incident {
  seq += 1;
  return {
    additional_details: null,
    admin_notes: null,
    category: "OTHER",
    created_at: NOW.toISOString(),
    description: "d",
    id: `inc-${seq}`,
    latitude: null,
    location: null,
    longitude: null,
    occurred_at: NOW.toISOString(),
    reference: `REF-${seq}`,
    status: "SUBMITTED",
    title: "t",
    updated_at: NOW.toISOString(),
    user_id: "user-1",
    ...overrides,
  };
}

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m, d, h, min, 0).toISOString();

describe("computeAdminStats empty input", () => {
  it("returns zeros and nulls without NaN", () => {
    const s = computeAdminStats([], [], NOW);
    expect(s.lastWeek).toBe(0);
    expect(s.avgResolve).toBeNull();
    expect(s.resolutionRate).toBeNull();
    expect(s.avgContacts).toBeNull();
    expect(s.perDay.every((d) => d.count === 0)).toBe(true);
    expect(s.byStatus.every((d) => d.count === 0)).toBe(true);
    expect(s.byType).toEqual([]);
    expect(s.byCategory).toEqual([]);
  });
});

describe("computeAdminStats per-day buckets", () => {
  it("has 14 buckets ending today", () => {
    const s = computeAdminStats([], [], NOW);
    expect(s.perDay).toHaveLength(DAYS);
    expect(s.perDay.at(-1)?.key).toBe("2026-5-15");
    expect(s.perDay[0]?.key).toBe("2026-5-2");
  });

  it("puts 23:59 and 00:01 in the right days", () => {
    const s = computeAdminStats(
      [
        alert({ created_at: at(2026, 5, 13, 23, 59) }),
        alert({ created_at: at(2026, 5, 14, 0, 1) }),
      ],
      [],
      NOW,
    );
    const count = (key: string) => s.perDay.find((d) => d.key === key)?.count;
    expect(count("2026-5-13")).toBe(1);
    expect(count("2026-5-14")).toBe(1);
  });

  it("ignores alerts older than 14 days and future-dated ones", () => {
    const s = computeAdminStats(
      [
        alert({ created_at: at(2026, 5, 1, 23, 59) }),
        alert({ created_at: at(2026, 5, 16, 0, 1) }),
        alert({ created_at: at(2026, 5, 2, 0, 0) }),
      ],
      [],
      NOW,
    );
    expect(s.perDay.reduce((n, d) => n + d.count, 0)).toBe(1);
    expect(s.perDay[0]?.count).toBe(1);
  });

  it("lastWeek equals the sum of the last 7 buckets", () => {
    const alerts = [0, 1, 3, 6, 7, 10].map((n) => alert({ created_at: at(2026, 5, 15 - n, 9) }));
    const s = computeAdminStats(alerts, [], NOW);
    expect(s.lastWeek).toBe(s.perDay.slice(-7).reduce((n, d) => n + d.count, 0));
    expect(s.lastWeek).toBe(4);
  });
});

describe("computeAdminStats resolution metrics", () => {
  const created = new Date(NOW.getTime() - 5 * DAY);
  const resolvedAfter = (ms: number, extra: Partial<SosAlert> = {}) =>
    alert({
      status: "RESOLVED",
      created_at: created.toISOString(),
      resolved_at: new Date(created.getTime() + ms).toISOString(),
      ...extra,
    });

  it("averages only RESOLVED alerts with resolved_at", () => {
    const s = computeAdminStats(
      [
        resolvedAfter(HOUR),
        resolvedAfter(3 * HOUR),
        alert({ status: "RESOLVED", resolved_at: null }),
        alert({ status: "ACTIVE", resolved_at: NOW.toISOString() }),
      ],
      [],
      NOW,
    );
    expect(s.avgResolve).toBe(2 * HOUR);
  });

  it("ignores negative durations", () => {
    const s = computeAdminStats([resolvedAfter(HOUR), resolvedAfter(-HOUR)], [], NOW);
    expect(s.avgResolve).toBe(HOUR);
    expect(computeAdminStats([resolvedAfter(-HOUR)], [], NOW).avgResolve).toBeNull();
  });

  it("excludes cancelled and recent open alerts from the rate", () => {
    const old = new Date(NOW.getTime() - 3 * DAY).toISOString();
    const recent = new Date(NOW.getTime() - 2 * HOUR).toISOString();
    const s = computeAdminStats(
      [
        resolvedAfter(HOUR),
        alert({ status: "ACTIVE", created_at: old }),
        alert({ status: "CANCELLED", created_at: old }),
        alert({ status: "ACTIVE", created_at: recent }),
      ],
      [],
      NOW,
    );
    expect(s.resolutionRate).toBe(50);
  });

  it("counts RESOLVED alerts raised in the last 24h", () => {
    const recent = new Date(NOW.getTime() - 2 * HOUR);
    const s = computeAdminStats(
      [
        alert({
          status: "RESOLVED",
          created_at: recent.toISOString(),
          resolved_at: new Date(recent.getTime() + HOUR).toISOString(),
        }),
      ],
      [],
      NOW,
    );
    expect(s.resolutionRate).toBe(100);
  });

  it("is null when nothing is closable", () => {
    const s = computeAdminStats([alert({ status: "CANCELLED" })], [], NOW);
    expect(s.resolutionRate).toBeNull();
  });

  it("averages contacts notified", () => {
    const s = computeAdminStats(
      [alert({ contacts_notified: 1 }), alert({ contacts_notified: 4 })],
      [],
      NOW,
    );
    expect(s.avgContacts).toBe(2.5);
  });
});

describe("computeAdminStats groupings", () => {
  it("lists all statuses in order with fills", () => {
    const s = computeAdminStats([alert({ status: "RESPONDING" })], [], NOW);
    expect(s.byStatus.map((r) => r.name)).toEqual(SOS_STATUSES);
    expect(s.byStatus.find((r) => r.name === "RESPONDING")?.count).toBe(1);
    expect(s.byStatus.every((r) => r.fill.startsWith("var(--"))).toBe(true);
    expect(s.byStatus[0]?.fill).toBe("var(--emergency)");
  });

  it("sorts types descending and defaults blank to GENERAL", () => {
    const s = computeAdminStats(
      [
        alert({ emergency_type: "FIRE" }),
        alert({ emergency_type: "MEDICAL" }),
        alert({ emergency_type: "MEDICAL" }),
        alert({ emergency_type: "" }),
        alert({ emergency_type: "" }),
        alert({ emergency_type: "" }),
      ],
      [],
      NOW,
    );
    expect(s.byType.map((t) => [t.name, t.count])).toEqual([
      ["GENERAL", 3],
      ["MEDICAL", 2],
      ["FIRE", 1],
    ]);
    expect(s.byType[0]?.label).toBe("General");
  });

  it("caps categories at 6", () => {
    const cats = [
      "ACCIDENT",
      "THEFT",
      "FIRE",
      "HARASSMENT",
      "SUSPICIOUS_ACTIVITY",
      "MEDICAL_EMERGENCY",
      "ROAD_HAZARD",
      "MISSING_PERSON",
    ] as const;
    const s = computeAdminStats(
      [],
      cats.map((category) => incident({ category })),
      NOW,
    );
    expect(s.byCategory).toHaveLength(6);
  });
});

describe("tally", () => {
  it("counts and sorts", () => {
    expect(tally(["a", "b", "b"], (x) => x).map((r) => r.name)).toEqual(["b", "a"]);
  });
});

describe("formatDuration", () => {
  it("uses minutes under an hour", () => {
    expect(formatDuration(0)).toBe("0 min");
    expect(formatDuration(59 * 60_000)).toBe("59 min");
  });
  it("uses hours from 60 min up to 48 h", () => {
    expect(formatDuration(60 * 60_000)).toBe("1.0 h");
    expect(formatDuration(90 * 60_000)).toBe("1.5 h");
    expect(formatDuration(47 * HOUR)).toBe("47.0 h");
  });
  it("uses days from 48 h", () => {
    expect(formatDuration(48 * HOUR)).toBe("2.0 d");
    expect(formatDuration(84 * HOUR)).toBe("3.5 d");
  });
});
