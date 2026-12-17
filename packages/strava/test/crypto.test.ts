import { describe, expect, it } from "vitest";
import { createTokenCipher } from "../src/index.ts";
import { accessToken, refreshCredential } from "./fixtures.ts";

const v1 = new Uint8Array(32).fill(17);
const v2 = new Uint8Array(32).fill(65);
const makeCipher = () => createTokenCipher({ activeKeyId: "v1", keys: { v1 } });

describe("token encryption", () => {
  it("encrypts with a new nonce on each call and authenticates the user identity", () => {
    const cipher = makeCipher();
    const first = cipher.encryptToken(accessToken, "user-A", "access");
    const second = cipher.encryptToken(accessToken, "user-A", "access");
    expect(first.split(":")[1]).not.toBe(second.split(":")[1]);
    expect(first).not.toContain(accessToken);
    expect(cipher.decryptToken(first, "user-A", "access")).toBe(accessToken);
    expect(() => cipher.decryptToken(first, "user-B", "access")).toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
  });

  it("rejects access and refresh ciphertexts swapped within the same connection", () => {
    const cipher = makeCipher();
    const access = cipher.encryptToken(accessToken, "user-A", "access");
    const refresh = cipher.encryptToken(refreshCredential, "user-A", "refresh");
    expect(cipher.decryptToken(refresh, "user-A", "refresh")).toBe(refreshCredential);
    expect(() => cipher.decryptToken(access, "user-A", "refresh"))
      .toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
    expect(() => cipher.decryptToken(refresh, "user-A", "access"))
      .toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
  });

  it.each([1, 2, 3])("rejects tampering with envelope component %s", (index) => {
    const cipher = makeCipher();
    const parts = cipher.encryptToken(accessToken, "user-A", "access").split(":");
    const bytes = Buffer.from(parts[index]!, "base64url");
    bytes[0] = bytes[0]! ^ 1;
    parts[index] = bytes.toString("base64url");
    expect(() => cipher.decryptToken(parts.join(":"), "user-A", "access"))
      .toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
  });

  it("decrypts older envelopes during rotation and authenticates the key ID", () => {
    const encrypted = makeCipher().encryptToken(accessToken, "user-A", "access");
    const rotated = createTokenCipher({ activeKeyId: "v2", keys: { v1, v2, alias: v1 } });
    expect(rotated.decryptToken(encrypted, "user-A", "access")).toBe(accessToken);
    expect(() => rotated.decryptToken(encrypted.replace(/^v1:/, "alias:"), "user-A", "access"))
      .toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
    const reencrypted = rotated.encryptToken(rotated.decryptToken(encrypted, "user-A", "access"), "user-A", "access");
    expect(reencrypted).toMatch(/^v2:/);
    const retired = createTokenCipher({ activeKeyId: "v2", keys: { v2 } });
    expect(retired.decryptToken(reencrypted, "user-A", "access")).toBe(accessToken);
    expect(() => retired.decryptToken(encrypted, "user-A", "access"))
      .toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
  });

  it("a secret of one service does not open as another's", () => {
    const other = createTokenCipher({ activeKeyId: "v1", keys: { v1 }, provider: "intervals" });
    const encrypted = other.encryptToken(accessToken, "user-A", "access");
    expect(other.decryptToken(encrypted, "user-A", "access")).toBe(accessToken);
    expect(() => makeCipher().decryptToken(encrypted, "user-A", "access"))
      .toThrow(expect.objectContaining({ code: "invalid_ciphertext" }));
  });

  it("rejects missing and malformed keys", () => {
    expect(() => createTokenCipher({ activeKeyId: "v1", keys: { v2 } }))
      .toThrow(expect.objectContaining({ code: "invalid_key" }));
    expect(() => createTokenCipher({ activeKeyId: "v1", keys: { v1: new Uint8Array(16) } }))
      .toThrow(expect.objectContaining({ code: "invalid_key" }));
  });
});
