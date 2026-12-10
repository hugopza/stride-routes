import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

const isDom = typeof window !== "undefined";

afterEach(() => {
  if (!isDom) return;
  cleanup();
  localStorage.clear();
});

// jsdom lacks matchMedia (used by next-themes / sonner).
if (isDom && !window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
