import { describe, expect, it } from "vitest";
import type { GameCardDoc } from "../../db/gameCards";
import { libraryItemLink } from "../library/libraryItemLink";
import { newLibraryItem } from "./libraryActions";
import { cardName } from "./useLibraryData";

describe("item names", () => {
  const added = newLibraryItem(
    { mediaType: "game", sourceId: "1942", name: " Hades ", platforms: [] },
    "backlogged",
  );

  it("stores the name an item is added with as its title", () => {
    expect(added.title).toBe("Hades");
  });

  it("prefers the card, then the item's title, then the source id", () => {
    const card = { id: "game:1942", name: "Hades II" } as GameCardDoc;
    expect(cardName(added, card)).toBe("Hades II");
    expect(cardName(added, undefined)).toBe("Hades");
    expect(cardName({ ...added, title: "" }, undefined)).toBe("1942");
  });

  it("names library cards from the title before the card is cached", () => {
    expect(libraryItemLink(added, undefined).name).toBe("Hades");
  });
});
