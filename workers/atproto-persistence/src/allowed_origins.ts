// Any Placemark deployment can point at this worker, so the frontend origins
// it trusts come from config, not from the request. Gates the credentialed
// CORS grant, the `/oauth/login` return origin, and the callback page's
// postMessage target; all three fail closed when ALLOWED_ORIGINS is unset.

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function parseOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol === "https:") {
    return url.origin;
  }
  // Plaintext only for local dev: a CORS grant or postMessage target on
  // http:// is readable by anyone on the network path.
  if (url.protocol === "http:" && LOOPBACK_HOSTNAMES.has(url.hostname)) {
    return url.origin;
  }
  return null;
}

/** Comma-separated origins. One bad entry is dropped, not fatal. */
export function parseAllowedOrigins(value: string | undefined): ReadonlySet<string> {
  if (!value) {
    return new Set();
  }
  const origins: string[] = [];
  for (const part of value.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const origin = parseOrigin(trimmed);
    if (origin) {
      origins.push(origin);
    } else {
      console.error(`ALLOWED_ORIGINS: ignoring unusable entry ${JSON.stringify(trimmed)}`);
    }
  }
  return new Set(origins);
}

/** The request's `Origin`, if it is configured. */
export function allowedRequestOrigin(
  request: Request,
  allowed: ReadonlySet<string>,
): string | null {
  const header = request.headers.get("origin");
  if (!header) {
    return null;
  }
  const origin = parseOrigin(header);
  return origin !== null && allowed.has(origin) ? origin : null;
}

/** The same check for an origin recovered from stored OAuth state. */
export function allowedOrigin(value: string | null, allowed: ReadonlySet<string>): string | null {
  return value !== null && allowed.has(value) ? value : null;
}

export function corsHeaders(
  request: Request,
  allowed: ReadonlySet<string>,
): Record<string, string> {
  const origin = allowedRequestOrigin(request, allowed);
  // Vary even on refusal, so a cached no-CORS response isn't served to an
  // allowed origin (or vice versa).
  if (!origin) return { Vary: "Origin" };
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  };
}

export function withCors(
  request: Request,
  response: Response,
  allowed: ReadonlySet<string>,
): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(corsHeaders(request, allowed))) {
    headers.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
