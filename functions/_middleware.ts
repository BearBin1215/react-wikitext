const anthropicUserAgents = [
  "ClaudeBot",
  "Claude-Web",
  "Claude-User",
  "Claude-SearchBot",
  "anthropic-ai",
];

interface PagesMiddlewareContext {
  request: Request;
  next: () => Promise<Response>;
}

export async function onRequest({ request, next }: PagesMiddlewareContext): Promise<Response> {
  const userAgent = request.headers.get("user-agent")?.toLowerCase() ?? "";
  const isAnthropicUserAgent = anthropicUserAgents.some((token) =>
    userAgent.includes(token.toLowerCase()),
  );

  if (!isAnthropicUserAgent) {
    return next();
  }

  const { pathname } = new URL(request.url);
  const isRobotsRead = pathname === "/robots.txt" && ["GET", "HEAD"].includes(request.method);
  if (isRobotsRead) {
    return next();
  }

  return new Response("Forbidden", {
    status: 403,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
