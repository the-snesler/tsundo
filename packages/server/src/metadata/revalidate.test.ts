import { describe, expect, it, vi } from "vitest";
import { Revalidator } from "./revalidate.js";

describe("Revalidator", () => {
  it("runs each key once at a time and frees it when the task settles", async () => {
    const revalidator = new Revalidator();
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const task = vi.fn(async (_items: number[]) => {
      await gate;
    });
    const keyOf = (id: number) => `k${id}`;

    revalidator.refresh("test", [1, 2], keyOf, task);
    revalidator.refresh("test", [2, 3], keyOf, task);
    expect(task.mock.calls.map(([items]) => items)).toEqual([[1, 2], [3]]);

    open();
    await revalidator.idle();
    revalidator.refresh("test", [1], keyOf, task);
    expect(task).toHaveBeenCalledTimes(3);
    await revalidator.idle();
  });

  it("logs a failed refresh instead of throwing, then allows a retry", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const revalidator = new Revalidator();
    const task = vi.fn(async () => {
      throw new Error("upstream down");
    });

    revalidator.refresh("test", [1], String, task);
    await revalidator.idle();
    expect(logged).toHaveBeenCalledTimes(1);
    revalidator.refresh("test", [1], String, task);
    await revalidator.idle();
    expect(task).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
});
