import { describe, expect, it } from "vitest";
import { parseAdminSos, parseLocation, parseStatus, sosTopic } from "./realtime";

const at = "2026-12-18T10:00:00.000Z";
const id = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b";

describe("parseLocation", () => {
  it("accepts a valid fix", () => {
    expect(parseLocation({ latitude: 17.4, longitude: 78.5, accuracy: 12, at })).toEqual({
      latitude: 17.4,
      longitude: 78.5,
      accuracy: 12,
      at,
    });
  });

  it("rejects non-numeric or out-of-range coordinates", () => {
    expect(parseLocation({ latitude: "17.4", longitude: 78.5, at })).toBeNull();
    expect(parseLocation({ latitude: 91, longitude: 78.5, at })).toBeNull();
    expect(parseLocation({ latitude: 17.4, longitude: -181, at })).toBeNull();
    expect(parseLocation({ latitude: Number.NaN, longitude: 78.5, at })).toBeNull();
  });

  it("rejects a missing or invalid timestamp", () => {
    expect(parseLocation({ latitude: 17.4, longitude: 78.5 })).toBeNull();
    expect(parseLocation({ latitude: 17.4, longitude: 78.5, at: "yesterday-ish" })).toBeNull();
  });

  it("drops a bad accuracy instead of rejecting the fix", () => {
    expect(parseLocation({ latitude: 1, longitude: 2, accuracy: -5, at })?.accuracy).toBeNull();
    expect(parseLocation({ latitude: 1, longitude: 2, accuracy: "far", at })?.accuracy).toBeNull();
  });
});

describe("parseStatus", () => {
  it("accepts known statuses only", () => {
    expect(parseStatus({ status: "RESPONDING", at })).toEqual({ status: "RESPONDING", at });
    expect(parseStatus({ status: "HACKED", at })).toBeNull();
    expect(parseStatus({ status: "RESOLVED" })).toBeNull();
  });
});

describe("parseAdminSos", () => {
  it("accepts a valid event", () => {
    expect(parseAdminSos({ id, status: "ACTIVE", emergency_type: "MEDICAL", at })).toEqual({
      id,
      status: "ACTIVE",
      emergency_type: "MEDICAL",
      at,
    });
  });

  it("rejects ids that aren't UUIDs, so they can't be turned into paths", () => {
    expect(
      parseAdminSos({ id: "../../auth?redirect=https://evil.example", status: "ACTIVE", at }),
    ).toBeNull();
    expect(parseAdminSos({ id: 42, status: "ACTIVE", at })).toBeNull();
  });

  it("falls back to GENERAL for an unknown emergency type", () => {
    expect(
      parseAdminSos({ id, status: "ACTIVE", emergency_type: "<b>x</b>", at })?.emergency_type,
    ).toBe("GENERAL");
    expect(
      parseAdminSos({ id, status: "ACTIVE", emergency_type: { a: 1 }, at })?.emergency_type,
    ).toBe("GENERAL");
  });
});

describe("sosTopic", () => {
  it("builds the per-SOS channel name", () => {
    expect(sosTopic(id)).toBe(`sos:${id}`);
  });
});
