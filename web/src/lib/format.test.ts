import { describe, expect, it } from "vitest";
import { DASH, formatDuration, formatPace, paceSecPerKm, parseDuration, parseKmToMetres } from "./format";

describe("format", () => {
  it("formats durations", () => {
    expect(formatDuration(5399)).toBe("1:29:59");
    expect(formatDuration(754)).toBe("12:34");
    expect(formatDuration(59.6)).toBe("1:00");
  });
  it("renders missing values as a dash, never 0", () => {
    expect(formatDuration(null)).toBe(DASH);
    expect(formatPace(null)).toBe(DASH);
    expect(paceSecPerKm(null, 3000)).toBeNull();
    expect(paceSecPerKm(10000, null)).toBeNull();
  });
  it("formats pace", () => {
    expect(formatPace(paceSecPerKm(21097.5, 5399))).toBe("4:16 /km");
    expect(formatPace(299.6)).toBe("5:00 /km");
  });
  it("parses durations", () => {
    expect(parseDuration("1:29:59")).toBe(5399);
    expect(parseDuration("50:00")).toBe(3000);
    expect(parseDuration("45")).toBe(2700);
    expect(parseDuration("")).toBeNull();
    expect(parseDuration("10:75")).toBeNull();
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration("0:00")).toBeNull();
  });
  it("parses km with comma or dot", () => {
    expect(parseKmToMetres("10,5")).toBe(10500);
    expect(parseKmToMetres("21.0975")).toBe(21098);
    expect(parseKmToMetres("")).toBeNull();
    expect(parseKmToMetres("-3")).toBeNull();
  });
});
