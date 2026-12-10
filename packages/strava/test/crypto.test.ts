import { describe, expect, it } from "vitest";
import { createTokenCipher } from "../src/index.ts";
import { accessToken } from "./fixtures.ts";

const v1 = new Uint8Array(32).fill(17);
const v2 = new Uint8Array(32).fill(65);
const makeCipher = () => createTokenCipher({ activeKeyId: "v1", keys: { v1 } });

describe("token encryption", () => {
  it("encrypts with a new nonce on each call and authenticates the user identity", () => {
    const cipher = makeCipher();
    const first = cipher.encryptToken(accessToken, "user-A");
    const second = cipher.encryptToken(accessToken, "user-A");
    expect(first.split(":")[1]).not.toBe(second.split(":")[1]);
    expect(first).not.toContain(accessToken);
    expect(cipher.decryptToken(first, "user-A")).toBe(accessToken);
    expect(() => cipher.decryptToken(first, "user-B")).toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
  });

  it.each([1, 2, 3])("rejects tampering with envelope component %s", (index) => {
    const cipher = makeCipher();
    const parts = cipher.encryptToken(accessToken, "user-A").split(":");
    const bytes = Buffer.from(parts[index]!, "base64url");
    bytes[0] = bytes[0]! ^ 1;
    parts[index] = bytes.toString("base64url");
    expect(() => cipher.decryptToken(parts.join(":"), "user-A"))
      .toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
  });

  it("decrypts older envelopes during rotation and authenticates the key ID", () => {
    const encrypted = makeCipher().encryptToken(accessToken, "user-A");
    const rotated = createTokenCipher({ activeKeyId: "v2", keys: { v1, v2, alias: v1 } });
    expect(rotated.decryptToken(encrypted, "user-A")).toBe(accessToken);
    expect(() => rotated.decryptToken(encrypted.replace(/^v1:/, "alias:"), "user-A"))
      .toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
    const reencrypted = rotated.encryptToken(rotated.decryptToken(encrypted, "user-A"), "user-A");
    expect(reencrypted).toMatch(/^v2:/);
    const retired = createTokenCipher({ activeKeyId: "v2", keys: { v2 } });
    expect(retired.decryptToken(reencrypted, "user-A")).toBe(accessToken);
    expect(() => retired.decryptToken(encrypted, "user-A"))
      .toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
  });

  it("rejects missing and malformed keys", () => {
    expect(() => createTokenCipher({ activeKeyId: "v1", keys: { v2 } }))
      .toThrow(expect.objectContaining({ code: "invalid_key" }));
    expect(() => createTokenCipher({ activeKeyId: "v1", keys: { v1: new Uint8Array(16) } }))
      .toThrow(expect.objectContaining({ code: "invalid_key" }));
  });
});
