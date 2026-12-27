import { describe, expect, it, vi } from "vitest";
import { createWikiparser } from "react-wikitext/parse";
import { prepareWikitext, serializeWikitextRenderSnapshot } from "react-wikitext/hast";
import { createWikitextWorkerExecutor } from "react-wikitext/preview";
import type { WikitextWorkerLike, WikitextWorkerRequest } from "react-wikitext/worker";

const parser = createWikiparser();
const snapshots = ["first", "second"].map((text) =>
  serializeWikitextRenderSnapshot(prepareWikitext(parser.parse(text))),
);
const request = (text = "first", signal?: AbortSignal) => ({
  requestId: "1",
  input: { key: text, revision: "1", text },
  signal,
});

function harness() {
  const events = new EventTarget();
  const postMessage = vi.fn<(message: unknown) => void>();
  const terminate = vi.fn();
  const worker: WikitextWorkerLike = {
    postMessage,
    terminate,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  };
  const transport = createWikitextWorkerExecutor(worker);
  return {
    ...transport,
    events,
    postMessage,
    terminate,
    emit(data: unknown) {
      events.dispatchEvent(new MessageEvent("message", { data }));
    },
    sent(index = 0) {
      const message = postMessage.mock.calls[index]?.[0] as WikitextWorkerRequest;
      if (message.type !== "compile") throw new Error("Expected a compile request.");
      return message;
    },
  };
}

describe("worker transport", () => {
  it("does not send an already aborted request", async () => {
    const worker = harness();
    const controller = new AbortController();
    controller.abort("stale");
    await expect(worker.executor(request("first", controller.signal))).rejects.toMatchObject({
      name: "AbortError",
      cause: "stale",
    });
    expect(worker.postMessage).not.toHaveBeenCalled();
    worker.dispose();
  });

  it("rejects an invalid snapshot and detaches cancellation after a valid result", async () => {
    const worker = harness();
    const invalid = worker.executor(request());
    worker.emit({ type: "result", id: worker.sent().id, snapshot: {} });
    await expect(invalid).rejects.toMatchObject({ code: "INVALID_DOCUMENT" });
    const controller = new AbortController();
    const result = worker.executor(request("second", controller.signal));
    worker.emit({ type: "result", id: worker.sent(1).id, snapshot: snapshots[1] });
    await expect(result).resolves.toMatchObject({ source: "second" });
    controller.abort();
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    worker.dispose();
  });

  it("isolates concurrent callers with the same requestId and out-of-order replies", async () => {
    const worker = harness();
    const first = worker.executor(request());
    const second = worker.executor(request("second"));
    const a = worker.sent(0);
    const b = worker.sent(1);
    expect(a.id).not.toBe(b.id);
    worker.emit({ type: "result", id: b.id, snapshot: snapshots[1] });
    worker.emit({ type: "result", id: a.id, snapshot: snapshots[0] });
    await expect(first).resolves.toMatchObject({ source: "first" });
    await expect(second).resolves.toMatchObject({ source: "second" });
    worker.dispose();
  });

  it("ignores unrelated messages without consuming a pending request", async () => {
    const worker = harness();
    const result = worker.executor(request());
    const { id } = worker.sent();
    worker.emit({ type: "progress", id });
    worker.emit({ type: "result", id: "unrelated", snapshot: snapshots[1] });
    worker.emit({ type: "result", id, snapshot: snapshots[0] });
    await expect(result).resolves.toMatchObject({ source: "first" });
    worker.dispose();
  });

  it("preserves worker error codes and source locations", async () => {
    const worker = harness();
    const result = worker.executor(request());
    const error = {
      name: "WikitextExpandError",
      code: "TEMPLATE_NOT_FOUND",
      message: "missing",
      location: { sourceId: "source:1", start: 2, end: 8 },
    };
    worker.emit({ type: "error", id: worker.sent().id, error });
    await expect(result).rejects.toMatchObject(error);
    worker.dispose();
  });

  it("rejects malformed replies and can handle the next request", async () => {
    const worker = harness();
    const invalid = worker.executor(request());
    worker.emit({ type: "error", id: worker.sent().id });
    await expect(invalid).rejects.toThrow(/invalid.*response/iu);
    const next = worker.executor(request("second"));
    worker.emit({ type: "result", id: worker.sent(1).id, snapshot: snapshots[1] });
    await expect(next).resolves.toMatchObject({ source: "second" });
    worker.dispose();
  });

  it("cleans up after postMessage throws", async () => {
    const worker = harness();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const error = new DOMException("cannot clone", "DataCloneError");
    worker.postMessage.mockImplementationOnce(() => {
      throw error;
    });
    await expect(worker.executor(request("first", controller.signal))).rejects.toBe(error);
    expect(remove).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    worker.dispose();
  });

  it("cancels locally even when cancellation cannot be sent and ignores late replies", async () => {
    const worker = harness();
    const controller = new AbortController();
    const first = worker.executor(request("first", controller.signal));
    const rejected = expect(first).rejects.toMatchObject({
      name: "AbortError",
      cause: "cancelled",
    });
    const id = worker.sent().id;
    worker.postMessage.mockImplementationOnce(() => {
      throw new Error("worker unavailable");
    });
    controller.abort("cancelled");
    await rejected;
    const second = worker.executor(request("second"));
    worker.emit({ type: "result", id, snapshot: snapshots[0] });
    worker.emit({ type: "result", id: worker.sent(2).id, snapshot: snapshots[1] });
    await expect(second).resolves.toMatchObject({ source: "second" });
    worker.dispose();
  });

  it.each(["error", "messageerror"])(
    "rejects all pending and future work after %s",
    async (type) => {
      const worker = harness();
      const first = worker.executor(request());
      const second = worker.executor(request("second"));
      const message =
        type === "error"
          ? "worker failed"
          : "The preview worker response could not be deserialized.";
      const failures = Promise.all([
        expect(first).rejects.toThrow(message),
        expect(second).rejects.toThrow(message),
      ]);
      worker.events.dispatchEvent(
        type === "error"
          ? new ErrorEvent(type, { message: "worker failed" })
          : new MessageEvent(type),
      );
      await failures;
      await expect(worker.executor(request())).rejects.toThrow(message);
      expect(worker.postMessage).toHaveBeenCalledTimes(2);
      worker.dispose();
    },
  );

  it("disposes once, settling every request even when postMessage fails", async () => {
    const worker = harness();
    const first = worker.executor(request());
    const second = worker.executor(request("second"));
    const rejected = Promise.all(
      [first, second].map((pending) =>
        expect(pending).rejects.toMatchObject({ name: "AbortError" }),
      ),
    );
    worker.postMessage.mockImplementation(() => {
      throw new Error("worker closed");
    });
    expect(() => worker.dispose()).not.toThrow();
    await rejected;
    worker.dispose();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    await expect(worker.executor(request())).rejects.toThrow(/disposed/u);
  });
});
