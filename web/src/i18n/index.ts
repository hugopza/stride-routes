import { ca, type Dictionary } from "./ca";
import { es } from "./es";
import { en } from "./en";

export type Locale = "ca" | "es" | "en";
export type DeepPartial<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly unknown[]
    ? T
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> }
      : T;

function merge<T>(base: T, over: DeepPartial<T> | undefined): T {
  if (!over) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    const b = (base as Record<string, unknown>)[k];
    out[k] =
      v && typeof v === "object" && !Array.isArray(v) && typeof b === "object"
        ? merge(b, v as DeepPartial<typeof b>)
        : v;
  }
  return out as T;
}

const dictionaries: Record<Locale, Dictionary> = {
  ca,
  es: merge<Dictionary>(ca, es),
  en: merge<Dictionary>(ca, en),
};

export function getDictionary(locale: Locale = "ca"): Dictionary {
  return dictionaries[locale] ?? ca;
}

/** Catalan is the default UI language. */
export const t: Dictionary = ca;
export type { Dictionary };
