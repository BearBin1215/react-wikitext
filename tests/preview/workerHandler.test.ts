import { describe, expect, it, vi } from "vitest";
import { createWikiparser } from "react-wikitext/parse";
import { createTemplateTableProvider, createWikitextCompiler } from "react-wikitext/expand";
import type { WikitextCompileCallOptions } from "react-wikitext/expand";
import { attachWikitextWorker, createWikitextWorkerHandler } from "react-wikitext/worker";
import type { WikitextWorkerScopeLike } from "react-wikitext/worker";

const compiler = () =>
  createWikitextCompiler({
    parser: createWikiparser(),
    provider: createTemplateTableProvider({ key: "worker", revision: "1", templates: {} }),
  });
const request = {
  type: "compile",
  id: "1",
  input: { key: "page", revision: "1", text: "[[Target]]" },
} as const;

describe("worker request lifetime", () => {
  it("does not prepare a cancelled compilation even when the compiler resolves later", async () => {
    const instance = compiler();
    const compilation = await instance.compile(request.input);
    let finish!: (value: typeof compilation) => void;
    const compile = vi.spyOn(instance, "compile").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const resolveLink = vi.fn();
    const handle = createWikitextWorkerHandler({ compiler: instance, prepare: { resolveLink } });
    const response = handle(request);
    await handle({ type: "cancel", id: request.id });
    expect(compile.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    finish(compilation);
    await expect(response).resolves.toEqual({ type: "cancelled", id: "1" });
    expect(resolveLink).not.toHaveBeenCalled();
    await instance.dispose();
  });

  it("stops in-flight requests on detach without disposing the host compiler", async () => {
    const instance = compiler();
    const dispose = vi.spyOn(instance, "dispose");
    const compile = vi.spyOn(instance, "compile").mockImplementation(
      (_input, options?: WikitextCompileCallOptions) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(new Error("cancelled")), {
            once: true,
          });
        }),
    );
    const listeners = new Set<(event: { readonly data: unknown }) => void>();
    const emit = (data: unknown) => {
      for (const listener of listeners) listener({ data });
    };
    const postMessage = vi.fn();
    const scope: WikitextWorkerScopeLike = {
      postMessage,
      addEventListener(_type, listener) {
        listeners.add(listener);
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener);
      },
    };
    const stop = attachWikitextWorker(scope, { compiler: instance });
    emit({ type: "unrelated" });
    expect(compile).not.toHaveBeenCalled();
    emit(request);
    stop();
    stop();
    expect(compile.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    emit(request);
    expect(compile).toHaveBeenCalledTimes(1);
    expect(postMessage).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    await instance.dispose();
  });
});
