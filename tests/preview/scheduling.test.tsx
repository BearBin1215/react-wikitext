import { act, cleanup, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareWikitext } from "@/hast";
import { createWikiparser } from "@/parse";
import { useWikitextPreview, type WikitextPreviewExecutor } from "@/preview";

const snapshot = prepareWikitext(createWikiparser().parse("ready"));
const input = (revision: string) => ({ key: "page", revision, text: revision });

describe("preview scheduling controls", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("keeps the first run immediate under Strict Mode", async () => {
    const executor = vi.fn<WikitextPreviewExecutor>(async () => snapshot);
    const { result } = renderHook(
      () => useWikitextPreview({ input: input("1"), executor, debounceMs: 500 }),
      { wrapper: StrictMode },
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(executor).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("ready");
  });

  it("runs on demand without waiting and debounces the next edit normally", async () => {
    const executor = vi.fn<WikitextPreviewExecutor>(async () => snapshot);
    const { result, rerender } = renderHook(
      (revision: string) =>
        useWikitextPreview({ input: input(revision), executor, debounceMs: 500 }),
      { initialProps: "1" },
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    rerender("2");
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(executor).toHaveBeenCalledTimes(1);

    act(() => result.current.run());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(executor).toHaveBeenCalledTimes(2);
    expect(result.current.displayedRevision).toBe("2");

    rerender("3");
    await act(() => vi.advanceTimersByTimeAsync(499));
    expect(executor).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(executor).toHaveBeenCalledTimes(3);
    expect(result.current.displayedRevision).toBe("3");
  });

  it.each(["throw", "reject"] as const)(
    "retains the snapshot after executor %s and allows retry",
    async (failure) => {
      const error = new Error("compile failed");
      const executor = vi.fn<WikitextPreviewExecutor>(() => {
        if (failure === "throw") throw error;
        return Promise.reject(error);
      });
      const { result } = renderHook(() =>
        useWikitextPreview({
          input: input("1"),
          executor,
          initialSnapshot: snapshot,
          debounceMs: 500,
        }),
      );
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(result.current).toMatchObject({ status: "error", error, snapshot });
      executor.mockResolvedValue(snapshot);
      act(() => result.current.run());
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(result.current.status).toBe("ready");
      expect(result.current.error).toBeUndefined();
    },
  );

  it("cancels queued work and ignores a late result from an executor that does not abort", async () => {
    let resolve!: (value: typeof snapshot) => void;
    const executor = vi.fn<WikitextPreviewExecutor>(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const { result, rerender } = renderHook(
      (revision: string) =>
        useWikitextPreview({ input: input(revision), executor, debounceMs: 500 }),
      { initialProps: "1" },
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => result.current.cancel());
    expect(executor.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    await act(async () => resolve(snapshot));
    expect(result.current.status).toBe("idle");
    expect(result.current.snapshot).toBeUndefined();

    rerender("2");
    act(() => result.current.cancel());
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(executor).toHaveBeenCalledTimes(1);
  });
});
