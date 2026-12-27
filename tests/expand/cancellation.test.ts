import { describe, expect, it, vi } from "vitest";
import {
  createWikitextCompiler,
  type WikitextTemplateRequest,
  type WikitextTemplateSnapshot,
} from "react-wikitext/expand";
import { createWikiparser } from "react-wikitext/parse";
import { templateProvider } from "../helpers/expand";

const parser = createWikiparser();
const input = { key: "page", revision: "1", text: "{{T}}" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("compiler cancellation", () => {
  it("stops waiting if the caller aborts during asynchronous release", async () => {
    const started = deferred<void>();
    const finish = deferred<void>();
    const release = vi.fn(() => {
      started.resolve();
      return finish.promise;
    });
    const compiler = createWikitextCompiler({
      parser,
      provider: {
        key: "test",
        open: () => ({ key: "test", revision: "1", get: () => null, release }),
      },
    });
    const controller = new AbortController();
    const pending = compiler.compile(input, { signal: controller.signal });
    await started.promise;
    controller.abort("stale");
    try {
      await expect(pending).rejects.toMatchObject({ code: "ABORTED", cause: "stale" });
      expect(release).toHaveBeenCalledTimes(1);
      expect(compiler.getStats().compiles).toBe(0);
    } finally {
      finish.resolve();
      await compiler.dispose();
    }
  });

  it.each(["get", "getMany"])(
    "keeps %s and its snapshots alive through nested fetches for the remaining subscriber",
    async (method) => {
      const started = deferred<AbortSignal | undefined>();
      const finishFirst = deferred<void>();
      const nestedStarted = deferred<void>();
      const finishNested = deferred<void>();
      const release = vi.fn();
      const read = vi.fn(async (request: WikitextTemplateRequest) => {
        if (request.title === "Template:T") {
          started.resolve(request.signal);
          await finishFirst.promise;
          return { title: request.title, source: "{{U}}" };
        }
        nestedStarted.resolve();
        await finishNested.promise;
        request.signal?.throwIfAborted();
        return { title: request.title, source: "ok" };
      });
      const compiler = createWikitextCompiler({
        parser,
        provider: {
          key: "test",
          open({ key }): WikitextTemplateSnapshot {
            return {
              key: "test",
              revision: "1",
              get: (_, request) => read(request),
              getMany:
                method === "getMany"
                  ? async (titles, requests) => ({ [titles[0]!]: await read(requests[0]!) })
                  : undefined,
              release: () => release(key),
            };
          },
        },
      });
      const controller = new AbortController();
      const cancelled = compiler.compile(input, { signal: controller.signal });
      const survivor = compiler.compile({ ...input, key: "other" });
      const signal = await started.promise;
      controller.abort("edited");
      await expect(cancelled).rejects.toMatchObject({ code: "ABORTED", cause: "edited" });
      expect(signal?.aborted).toBe(false);
      expect(release).not.toHaveBeenCalled();
      finishFirst.resolve();
      await nestedStarted.promise;
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith("page");
      expect(release).not.toHaveBeenCalledWith("other");
      finishNested.resolve();
      await expect(survivor).resolves.toMatchObject({
        status: "complete",
        snapshot: { source: "ok" },
        stats: { providerRequests: 1 },
      });
      expect(read).toHaveBeenCalledTimes(2);
      expect(release).toHaveBeenCalledTimes(2);
      expect(release).toHaveBeenCalledWith("page");
      expect(release).toHaveBeenCalledWith("other");
      await compiler.dispose();
    },
  );

  it("starts a fresh request after all subscribers cancel and ignores late results", async () => {
    const first = deferred<void>();
    const next = deferred<void>();
    const started = deferred<AbortSignal | undefined>();
    const get = vi.fn(async (title: string, request: WikitextTemplateRequest) => {
      if (request.pageName === "page") {
        started.resolve(request.signal);
        await first.promise;
        return null;
      }
      await next.promise;
      return { title, source: "ok" };
    });
    const compiler = createWikitextCompiler({ parser, provider: templateProvider(get) });
    const a = new AbortController();
    const b = new AbortController();
    const one = compiler.compile(input, { signal: a.signal });
    const two = compiler.compile(input, { signal: b.signal });
    const signal = await started.promise;
    b.abort("second");
    expect(signal?.aborted).toBe(false);
    a.abort("last");
    await expect(one).rejects.toMatchObject({ code: "ABORTED", cause: "last" });
    await expect(two).rejects.toMatchObject({ code: "ABORTED", cause: "second" });
    expect(signal?.reason).toBe("last");

    const retry = compiler.compile(input, { pageName: "Retry" });
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    first.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(compiler.getStats().fetch.entries).toBe(0);
    const concurrent = compiler.compile(input, { pageName: "Other" });
    next.resolve();
    for (const result of await Promise.all([retry, concurrent])) {
      expect(result.snapshot.source).toBe("ok");
    }
    expect(get).toHaveBeenCalledTimes(2);
    await compiler.dispose();
  });

  it("cancels while opening a snapshot and releases it if the provider resolves later", async () => {
    const opening = deferred<WikitextTemplateSnapshot>();
    const release = vi.fn();
    const get = vi.fn(() => null);
    const compiler = createWikitextCompiler({
      parser,
      provider: { key: "test", open: () => opening.promise },
    });
    const controller = new AbortController();
    const result = compiler.compile({ ...input, text: "plain" }, { signal: controller.signal });
    controller.abort("stale");
    await expect(result).rejects.toMatchObject({ code: "ABORTED", cause: "stale" });
    opening.resolve({ key: "test", revision: "1", get, release });
    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
    expect(get).not.toHaveBeenCalled();
    expect(compiler.getStats().compiles).toBe(0);
    await compiler.dispose();
  });

  it("stops shared and queued work on dispose, even without a caller signal", async () => {
    const started = deferred<AbortSignal | undefined>();
    const release = vi.fn();
    const get = vi.fn((_: string, request: WikitextTemplateRequest) => {
      started.resolve(request.signal);
      return new Promise<null>(() => {});
    });
    const compiler = createWikitextCompiler({
      parser,
      fetch: { concurrency: 1 },
      provider: { key: "test", open: () => ({ key: "test", revision: "1", get, release }) },
    });
    const page = { ...input, text: "{{A}}{{B}}" };
    const results = Promise.all(
      [compiler.compile(page), compiler.compile(page)].map((result) =>
        expect(result).rejects.toMatchObject({ code: "ABORTED" }),
      ),
    );
    const signal = await started.promise;
    await compiler.dispose();
    await results;
    expect(signal?.aborted).toBe(true);
    expect(get).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(2);
    await expect(compiler.compile(input)).rejects.toMatchObject({ code: "DISPOSED" });
  });

  it.each(["invalidate", "clearCache"] as const)(
    "isolates pending fetches across %s",
    async (reset) => {
      const started = deferred<void>();
      const first = deferred<void>();
      const second = deferred<void>();
      const get = vi.fn(async (title: string, request: WikitextTemplateRequest) => {
        started.resolve();
        await (request.pageName === "page" ? first.promise : second.promise);
        return { title, source: "ok" };
      });
      const compiler = createWikitextCompiler({ parser, provider: templateProvider(get) });
      const before = compiler.compile(input);
      await started.promise;
      compiler[reset]();
      const after = compiler.compile(input, { pageName: "After" });
      await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
      first.resolve();
      await expect(before).resolves.toMatchObject({ status: "complete" });
      expect(compiler.getStats().fetch.entries).toBe(0);
      expect(compiler.getStats().program.entries).toBe(0);
      second.resolve();
      await expect(after).resolves.toMatchObject({ status: "complete" });
      expect(compiler.getStats().fetch.entries).toBe(1);
      await compiler.compile(input);
      expect(get).toHaveBeenCalledTimes(2);
      await compiler.dispose();
    },
  );
});
