import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * A strict Content-Security-Policy with a fresh nonce on every page: only the app's own scripts
 * run, so even if something typed (a client name, a note) slipped through as HTML, it couldn't
 * execute. Inline style attributes stay allowed (bars and widths), scripts don't.
 */
function contentSecurityPolicy(nonce: string, local: boolean) {
  const dev = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Once online (https), any http:// address is upgraded; not on this computer (http://localhost).
    ...(dev || local ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

// Sign-in check is optimistic only: the API verifies the session on every call.
export function proxy(request: NextRequest) {
  // Calls to the API (rewritten to it by next.config) carry the shared key that proves they came
  // through this app. Whatever the browser sent under that name is replaced.
  if (request.nextUrl.pathname.startsWith("/api/")) {
    const headers = new Headers(request.headers);
    headers.delete("x-internal-key");
    if (process.env.INTERNAL_KEY) headers.set("x-internal-key", process.env.INTERNAL_KEY);
    return NextResponse.next({ request: { headers } });
  }
  const signedIn = request.cookies.has("access_token");
  const { pathname } = request.nextUrl;
  const isLogin = pathname === "/login";
  // The invitation link works without an account yet.
  const isInvite = pathname.startsWith("/invite/");

  if (!signedIn && !isLogin && !isInvite) {
    const url = new URL("/login", request.url);
    if (pathname !== "/") url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
  if (signedIn && isLogin) return NextResponse.redirect(new URL("/", request.url));

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = contentSecurityPolicy(nonce, ["localhost", "127.0.0.1"].includes(request.nextUrl.hostname));
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  // Everything except the API rewrite, Next internals and static files.
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|svg|webp|ico)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
