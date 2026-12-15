import { expect, it, vi } from "vitest";
import {
  allowedOrigin,
  allowedRequestOrigin,
  corsHeaders,
  parseAllowedOrigins,
  parseOrigin,
  withCors,
} from "./allowed_origins";

const APP = "https://app.placemark.io";

function requestFrom(origin: string | null): Request {
  return new Request("https://worker.example/rpc", {
    method: "POST",
    headers: origin === null ? {} : { Origin: origin },
  });
}

it.for([
  [APP, APP],
  ["https://app.placemark.io/some/path?q=1", APP],
  ["http://localhost:5173", "http://localhost:5173"],
  ["http://127.0.0.1:8799", "http://127.0.0.1:8799"],
] as Array<[string, string]>)("parseOrigin canonicalizes %s", ([input, expected]) => {
  expect(parseOrigin(input)).toBe(expected);
});

it.for(["null", "", "/", "javascript:alert(1)", "file:///etc/passwd"])(
  "parseOrigin rejects %s",
  (input) => {
    expect(parseOrigin(input)).toBeNull();
  },
);

it.for(["http://app.placemark.io", "http://192.168.1.4:5173", "http://localhost.evil.com"])(
  "parseOrigin rejects non-loopback plaintext %s",
  (input) => {
    expect(parseOrigin(input)).toBeNull();
  },
);

it("parses a comma-separated allowlist", () => {
  expect(parseAllowedOrigins(`${APP}, https://staging.placemark.io`)).toStrictEqual(
    new Set([APP, "https://staging.placemark.io"]),
  );
});

it("canonicalizes allowlist entries so a trailing path still matches", () => {
  const allowed = parseAllowedOrigins("https://app.placemark.io/");
  expect(allowedRequestOrigin(requestFrom(APP), allowed)).toBe(APP);
});

it("drops unusable allowlist entries instead of failing the whole set", () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(parseAllowedOrigins(`not-a-url, ${APP}, , http://app.placemark.io`)).toStrictEqual(
    new Set([APP]),
  );
  expect(consoleError).toHaveBeenCalledTimes(2);
  consoleError.mockRestore();
});

it.for([undefined, "", "   ", ","])("fails closed when ALLOWED_ORIGINS is %o", (value) => {
  expect(parseAllowedOrigins(value)).toStrictEqual(new Set());
});

it.for([
  ["an allowed origin", APP, APP],
  ["an unlisted origin", "https://evil.com", null],
  // Same-site, so SameSite=Lax cookies ride along with its requests.
  ["a same-site sibling subdomain", "https://evil.placemark.io", null],
  ["a suffix near-match", "https://app.placemark.io.evil.com", null],
  ["a scheme downgrade", "http://app.placemark.io", null],
  ["a port mismatch", "https://app.placemark.io:8443", null],
] as Array<[string, string, string | null]>)(
  "allowedRequestOrigin rejects %s",
  ([, origin, expected]) => {
    expect(allowedRequestOrigin(requestFrom(origin), parseAllowedOrigins(APP))).toBe(expected);
  },
);

it("allowedRequestOrigin returns null when there is no Origin header", () => {
  expect(allowedRequestOrigin(requestFrom(null), parseAllowedOrigins(APP))).toBeNull();
});

it.for([
  [APP, APP],
  ["https://evil.com", null],
  [null, null],
] as Array<[string | null, string | null]>)("allowedOrigin gates %o", ([value, expected]) => {
  expect(allowedOrigin(value, parseAllowedOrigins(APP))).toBe(expected);
});

it("grants credentialed CORS to an allowed origin", () => {
  expect(corsHeaders(requestFrom(APP), parseAllowedOrigins(APP))).toStrictEqual({
    "Access-Control-Allow-Origin": APP,
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  });
});

it("emits no CORS grant for a refused origin, but still varies on Origin", () => {
  const headers = corsHeaders(requestFrom("https://evil.com"), parseAllowedOrigins(APP));
  expect(headers).toStrictEqual({ Vary: "Origin" });
});

it("withCors preserves the response and adds the grant", async () => {
  const response = withCors(
    requestFrom(APP),
    new Response("hi", { status: 201, headers: { "Content-Type": "text/plain" } }),
    parseAllowedOrigins(APP),
  );

  expect(response.status).toBe(201);
  expect(response.headers.get("content-type")).toBe("text/plain");
  expect(response.headers.get("access-control-allow-origin")).toBe(APP);
  expect(await response.text()).toBe("hi");
});

it("withCors leaves no stale grant on a refused origin", () => {
  const response = withCors(
    requestFrom("https://evil.com"),
    new Response(null, { status: 204 }),
    parseAllowedOrigins(APP),
  );

  expect(response.headers.get("access-control-allow-origin")).toBeNull();
  expect(response.headers.get("access-control-allow-credentials")).toBeNull();
});
