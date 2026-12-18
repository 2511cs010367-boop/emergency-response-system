import { describe, expect, it } from "vitest";
import { safeRedirect } from "./redirect";

describe("safeRedirect", () => {
  it("keeps same-site paths", () => {
    expect(safeRedirect("/sos/live/abc?x=1", "/dashboard")).toBe("/sos/live/abc?x=1");
  });
  it("falls back when missing or empty", () => {
    expect(safeRedirect(undefined, "/dashboard")).toBe("/dashboard");
    expect(safeRedirect("", "/dashboard")).toBe("/dashboard");
  });
  it("rejects absolute and protocol-relative URLs", () => {
    expect(safeRedirect("https://evil.example", "/d")).toBe("/d");
    expect(safeRedirect("//evil.example", "/d")).toBe("/d");
    expect(safeRedirect("javascript:alert(1)", "/d")).toBe("/d");
  });
  it("rejects backslash tricks", () => {
    expect(safeRedirect("/\\evil.example", "/d")).toBe("/d");
    expect(safeRedirect("/a\\b", "/d")).toBe("/d");
  });
  it("rejects embedded schemes and control characters", () => {
    expect(safeRedirect("/x?next=https://evil.example", "/d")).toBe("/d");
    expect(safeRedirect("/\t/evil.example", "/d")).toBe("/d");
  });
});
