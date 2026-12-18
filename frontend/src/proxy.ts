import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic redirect only: real authentication happens in FastAPI on every request
 * (the session cookie is verified there). This just avoids rendering app pages
 * for visitors who obviously have no session cookie.
 */
export function proxy(req: NextRequest) {
  if (!req.cookies.has("axis_session")) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/dashboard/:path*", "/assistant/:path*", "/conversations/:path*", "/contacts/:path*", "/calendar/:path*", "/tasks/:path*", "/drafts/:path*", "/knowledge/:path*", "/memory/:path*", "/settings/:path*", "/dev/:path*"],
};
