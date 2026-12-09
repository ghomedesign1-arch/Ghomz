import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { auth } from "@/auth";

/**
 * The host this request actually arrived on. NextAuth builds the request URL
 * from AUTH_URL/NEXTAUTH_URL when that is set, which points every preview
 * deployment at the production domain. Reading the forwarded host keeps a
 * preview login on the preview host, and the production behaviour unchanged.
 */
function originOf(req: NextRequest): string {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") ?? "https";
  return host ? `${proto}://${host}` : req.nextUrl.origin;
}

export default auth((req) => {
  const isLoggedIn = !!req.auth;
  const { pathname } = req.nextUrl;

  if (isLoggedIn && pathname === "/login") {
    return NextResponse.redirect(new URL("/", originOf(req)));
  }

  if (!isLoggedIn && pathname !== "/login") {
    const url = new URL("/login", originOf(req));
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
});

export const config = {
  // Run on every path except static assets and the auth handlers themselves.
  matcher: ["/((?!api/auth|_next/static|_next/image|fonts|favicon.ico).*)"],
};
