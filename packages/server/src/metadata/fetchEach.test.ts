import { describe, expect, it } from "vitest";
import { fetchEach } from "./fetchEach.js";

describe("fetchEach", () => {
  it("keeps successes, dropping not-founds and failed ids", async () => {
    const found = await fetchEach([1, 2, 3, 4], async (id) => {
      if (id === 2) throw new Error("removed upstream");
      return id === 3 ? null : id * 10;
    });
    expect(found).toEqual([10, 40]);
  });

  it("throws only when every id failed", async () => {
    await expect(
      fetchEach([1, 2], async (id) => {
        throw new Error(`down ${id}`);
      }),
    ).rejects.toThrow("down 1");
    expect(await fetchEach([1], async () => null)).toEqual([]);
    expect(await fetchEach([], async () => 1)).toEqual([]);
  });
});
