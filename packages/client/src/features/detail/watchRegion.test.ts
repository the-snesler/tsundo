import { describe, expect, it } from "vitest";
import { browserRegion, offerLabel } from "./watchRegion";

describe("browserRegion", () => {
  it("takes the first locale that names a region", () => {
    expect(browserRegion(["en", "en-GB", "en-US"])).toBe("GB");
  });

  it("is null when no locale names one, so the server picks", () => {
    expect(browserRegion(["en", "es-419"])).toBeNull();
  });
});

describe("offerLabel", () => {
  it("labels each kind, with a price when there is one", () => {
    expect(offerLabel({ kind: "stream", price: null, currency: null })).toBe(
      "Stream",
    );
    expect(offerLabel({ kind: "ads", price: null, currency: null })).toBe(
      "With ads",
    );
    expect(
      offerLabel({ kind: "rent", price: 3.99, currency: "USD" }, "en-US"),
    ).toBe("Rent $3.99");
    expect(
      offerLabel({ kind: "buy", price: 9.99, currency: "EUR" }, "de-DE"),
    ).toBe("Buy 9,99\u00a0€");
  });

  it("drops a price it can't format", () => {
    expect(offerLabel({ kind: "buy", price: 5, currency: "??" })).toBe("Buy");
  });
});
