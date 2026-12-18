import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDateTime, labelize, timeAgo } from "@/lib/phoenix/constants";

describe("labelize", () => {
  it("title-cases underscore-separated values", () => {
    expect(labelize("NATURAL_DISASTER")).toBe("Natural Disaster");
    expect(labelize("ACTIVE")).toBe("Active");
    expect(labelize("")).toBe("");
  });
});

describe("formatDateTime", () => {
  it("returns a dash for null, undefined and empty", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime(undefined)).toBe("—");
    expect(formatDateTime("")).toBe("—");
  });

  it("formats a normal value", () => {
    const out = formatDateTime("2026-03-05T10:30:00");
    expect(out).toContain("2026");
    expect(out).not.toBe("—");
  });
});

describe("timeAgo", () => {
  const NOW = new Date("2026-06-15T12:00:00Z");
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("returns a dash for null and undefined", () => {
    expect(timeAgo(null)).toBe("—");
    expect(timeAgo(undefined)).toBe("—");
  });

  it("covers just now, minutes, hours and days", () => {
    expect(timeAgo(ago(20_000))).toBe("just now");
    expect(timeAgo(ago(5 * 60_000))).toBe("5m ago");
    expect(timeAgo(ago(3 * 3_600_000))).toBe("3h ago");
    expect(timeAgo(ago(2 * 86_400_000))).toBe("2d ago");
  });

  it("falls back to a formatted date after 30 days", () => {
    const value = ago(40 * 86_400_000);
    expect(timeAgo(value)).toBe(formatDateTime(value));
  });
});
