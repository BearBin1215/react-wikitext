// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { onRequest } from "../../functions/_middleware";

function createContext(path: string, userAgent: string, method = "GET") {
  const next = vi.fn(async () => new Response("site response"));
  return {
    context: {
      request: new Request(`https://react-wikitext.pages.dev${path}`, {
        method,
        headers: { "user-agent": userAgent },
      }),
      next,
    },
    next,
  };
}

describe("Cloudflare Pages Anthropic middleware", () => {
  it.each(["ClaudeBot", "Claude-Web", "Claude-User", "Claude-SearchBot", "anthropic-ai"])(
    "blocks %s outside robots.txt",
    async (userAgent) => {
      const { context, next } = createContext("/guide/usage", `${userAgent}/1.0`);

      const response = await onRequest(context);

      expect(response.status).toBe(403);
      expect(next).not.toHaveBeenCalled();
    },
  );

  it.each(["GET", "HEAD"])("allows %s access to robots.txt", async (method) => {
    const { context, next } = createContext("/robots.txt?source=bot", "ClaudeBot", method);

    const response = await onRequest(context);

    expect(response.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
  });

  it("blocks Anthropic requests to other paths and methods", async () => {
    const { context, next } = createContext("/robots.txt", "anthropic-ai", "POST");

    const response = await onRequest(context);

    expect(response.status).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("passes through other user agents", async () => {
    const { context, next } = createContext("/guide/usage", "Mozilla/5.0");

    const response = await onRequest(context);

    expect(response.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
  });
});
