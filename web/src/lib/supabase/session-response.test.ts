// @vitest-environment node
import { describe, expect, it } from "vitest";
import { NextResponse } from "next/server";
import { NO_STORE, writeSessionCookies } from "./session-response";

describe("writeSessionCookies", () => {
  it("propagates refreshed cookies and SDK headers, and forces no-store", () => {
    const res = writeSessionCookies(
      NextResponse.redirect("http://localhost/"),
      [{ name: "sb-test-auth-token", value: "synthetic", options: { httpOnly: true, path: "/" } }],
      { "Cache-Control": "private, no-cache", Expires: "0" },
    );
    expect(res.cookies.get("sb-test-auth-token")?.value).toBe("synthetic");
    expect(res.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(res.headers.get("Expires")).toBe("0");
    expect(res.headers.get("set-cookie")).toContain("sb-test-auth-token=synthetic");
  });
});
