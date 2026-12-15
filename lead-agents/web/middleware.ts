import { NextResponse, type NextRequest } from 'next/server';

/**
 * Pages are only served to a browser that holds a session cookie. The API on port 4000 of the same
 * host sets it (cookies are shared across ports of one host) and checks it on every request, so this
 * is the first gate, not the only one: a stale or forged cookie gets no data, and the page then
 * sends the browser to /login.
 */

const SESSION_COOKIE = 'mw_session';

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const signedIn = Boolean(request.cookies.get(SESSION_COOKIE)?.value);

  if (pathname === '/login') return NextResponse.next();
  if (signedIn) return NextResponse.next();

  const url = request.nextUrl.clone();
  url.pathname = '/login';
  url.search = pathname === '/' && !search ? '' : `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Everything except Next's own assets and the favicon.
  matcher: ['/((?!_next/static|_next/image|icon.svg|favicon.ico).*)'],
};
