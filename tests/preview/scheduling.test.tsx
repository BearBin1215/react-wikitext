import { act, cleanup, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareWikitext } from "react-wikitext/hast";
import { createWikiparser } from "react-wikitext/parse";
import { useWikitextPreview, type WikitextPreviewExecutor } from "react-wikitext/preview";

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

  it("keeps a failed retry's snapshot on the same page only, even when revisions match", async () => {
    const firstError = new Error("first page failed");
    const secondError = new Error("second page failed");
    const executor = vi
      .fn<WikitextPreviewExecutor>()
      .mockResolvedValueOnce(snapshot)
      .mockRejectedValueOnce(firstError)
      .mockRejectedValueOnce(secondError);
    const renders: ReturnType<typeof useWikitextPreview>[] = [];
    const { result, rerender } = renderHook(
      (key: string) => {
        const preview = useWikitextPreview({ input: { ...input("1"), key }, executor });
        renders.push(preview);
        return preview;
      },
      { initialProps: "first" },
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => result.current.run());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current).toMatchObject({ status: "error", snapshot, error: firstError });

    renders.length = 0;
    rerender("second");
    for (const preview of renders) {
      expect(preview.snapshot).toBeUndefined();
      expect(preview.displayedRevision).toBeUndefined();
      expect(preview.error).toBeUndefined();
      expect(preview.status).not.toBe("error");
    }
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current).toMatchObject({ status: "error", error: secondError });
    expect(result.current.snapshot).toBeUndefined();
    expect(result.current.displayedRevision).toBeUndefined();
  });

  it("starts immediately when returning before the intervening page runs", async () => {
    const executor = vi.fn<WikitextPreviewExecutor>(async () => snapshot);
    const { result, rerender } = renderHook(
      (key: string) => useWikitextPreview({ input: { ...input("1"), key }, executor }),
      { initialProps: "first" },
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    rerender("second");
    rerender("first");
    expect(result.current.snapshot).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(executor).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe("ready");
  });

  it("honors cancel after run in the same event and accepts a later retry", async () => {
    const executor = vi.fn<WikitextPreviewExecutor>(async () => snapshot);
    const { result, rerender } = renderHook(
      (revision: string) => useWikitextPreview({ input: input(revision), executor }),
      { initialProps: "1" },
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    rerender("2");
    act(() => {
      result.current.run();
      result.current.cancel();
    });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(result.current).toMatchObject({ status: "idle", snapshot, displayedRevision: "1" });
    expect(executor).toHaveBeenCalledTimes(1);
    act(() => result.current.run());
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.displayedRevision).toBe("2");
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
