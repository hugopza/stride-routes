import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { StravaError } from "./errors";
import { nonEmptyString } from "./internal";

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;

export interface TokenCipherConfig {
  activeKeyId: string;
  keys: Readonly<Record<string, Uint8Array>>;
  /** Service the secret belongs to: bound to the ciphertext, so one service's secret never opens as another's. */
  provider?: string;
}

export type TokenKind = "access" | "refresh";

export interface TokenCipher {
  encryptToken(token: string, userId: string, kind: TokenKind): string;
  decryptToken(envelope: string, userId: string, kind: TokenKind): string;
}

function decodeBase64Url(value: string | undefined, byteLength?: number): Buffer {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) throw new StravaError("invalid_ciphertext");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value || (byteLength !== undefined && bytes.length !== byteLength)) {
    throw new StravaError("invalid_ciphertext");
  }
  return bytes;
}

function associatedData(userId: string, keyId: string, provider: string, kind: TokenKind): Buffer {
  if (kind !== "access" && kind !== "refresh") throw new StravaError("invalid_input");
  return Buffer.from(JSON.stringify([userId, keyId, provider, kind]), "utf8");
}

export function createTokenCipher({ activeKeyId, keys, provider = "strava" }: TokenCipherConfig): TokenCipher {
  const keyring = new Map<string, Buffer>();
  for (const [id, key] of Object.entries(keys)) {
    if (!KEY_ID.test(id) || !(key instanceof Uint8Array) || key.byteLength !== KEY_BYTES) {
      throw new StravaError("invalid_key");
    }
    keyring.set(id, Buffer.from(key));
  }
  const activeKey = keyring.get(activeKeyId);
  if (!activeKey) throw new StravaError("invalid_key");

  return {
    encryptToken(token, userId, kind) {
      if (!nonEmptyString(token) || !nonEmptyString(userId)) throw new StravaError("invalid_input");
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv("aes-256-gcm", activeKey, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(associatedData(userId, activeKeyId, provider, kind));
      const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
      return [activeKeyId, nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url")].join(":");
    },
    decryptToken(envelope, userId, kind) {
      if (!nonEmptyString(userId)) throw new StravaError("invalid_input");
      const [id, encodedNonce, encodedTag, encodedCiphertext, ...extra] = envelope.split(":");
      const key = id === undefined ? undefined : keyring.get(id);
      if (id === undefined || !key || extra.length > 0) throw new StravaError("invalid_ciphertext");
      const nonce = decodeBase64Url(encodedNonce, NONCE_BYTES);
      const tag = decodeBase64Url(encodedTag, TAG_BYTES);
      const ciphertext = decodeBase64Url(encodedCiphertext);
      const aad = associatedData(userId, id, provider, kind);
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
      } catch {
        throw new StravaError("invalid_ciphertext");
      }
    },
  };
}
