import { describe, expect, it } from "vitest";
import { localeRegion, parseRegion } from "./watch.js";

describe("parseRegion", () => {
  it("accepts known alpha-2 codes in any case", () => {
    expect(parseRegion("US")).toBe("US");
    expect(parseRegion("gb")).toBe("GB");
  });

  it("rejects unknown, numeric and malformed regions", () => {
    for (const value of ["XX", "ZZ", "419", "USA", "U", "", null, undefined]) {
      expect(parseRegion(value)).toBeNull();
    }
  });
});

describe("localeRegion", () => {
  it("reads the region subtag", () => {
    expect(localeRegion("en-GB")).toBe("GB");
    expect(localeRegion("pt-BR")).toBe("BR");
    expect(localeRegion("zh-Hant-TW")).toBe("TW");
  });

  it("is null for locales without a usable region", () => {
    expect(localeRegion("en")).toBeNull();
    expect(localeRegion("es-419")).toBeNull();
    expect(localeRegion("und")).toBeNull();
    expect(localeRegion("not a locale")).toBeNull();
  });
});
