import { describe, expect, it } from "vitest";
import { authProblem, callbackTarget, signupOpen } from "./auth";

describe("auth helpers", () => {
  it("turns Supabase errors into something a person can act on", () => {
    expect(authProblem({ code: "invalid_credentials", status: 400 })).toBe("credentials");
    expect(authProblem({ code: "user_already_exists", status: 422 })).toBe("exists");
    expect(authProblem({ code: "signup_disabled", status: 422 })).toBe("closed");
    expect(authProblem({ status: 429 })).toBe("limit");
    expect(authProblem({ name: "AuthRetryableFetchError", status: 0 })).toBe("network");
    expect(authProblem({ code: "something_new", status: 500 })).toBe("other");
  });
  it("e-mail links land only on known pages", () => {
    expect(callbackTarget("/auth/nova-contrasenya")).toBe("/auth/nova-contrasenya");
    for (const bad of [null, "", "//evil.example", "https://evil.example", "/pla"]) expect(callbackTarget(bad)).toBe("/");
  });
  it("offers new accounts only when the project says so", async () => {
    const reply = (body: unknown) => (async () => Response.json(body)) as unknown as typeof fetch;
    expect(await signupOpen(reply({ disable_signup: false }))).toBe(true);
    expect(await signupOpen(reply({ disable_signup: true }))).toBe(false);
    expect(await signupOpen(reply({}))).toBeNull();
    expect(await signupOpen((async () => { throw new TypeError("offline"); }) as unknown as typeof fetch)).toBeNull();
  });
});
