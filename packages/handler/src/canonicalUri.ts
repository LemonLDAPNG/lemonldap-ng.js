/**
 * Canonical form of an URI, as web servers do before routing requests to
 * applications: the path is percent-decoded and normalized (duplicate slashes
 * removed). The query string is left untouched since some rules contain GET
 * parameters.
 *
 * This is a port of Lemonldap::NG::Handler::Main::canonicalUri(), with
 * intentional differences for Node.js:
 *
 * - the path is decoded until it is stable, because an application or its
 *   framework may decode it more than once ("%252f");
 * - a path containing "." or ".." segments, in its raw or decoded form, is
 *   rejected: Node.js routers (Express, Fastify, ...) do not normalize dot
 *   segments, so removing them here would make the handler decide on a path
 *   the application does not serve ("/admin/..%2Fpublic" would be seen as
 *   "/public" by the handler but routed under "/admin" by Express).
 *
 * Location rules must be matched against the path the protected application
 * will serve, otherwise they can be bypassed with an encoded URL: the
 * canonicalization used for CVE-2020-24660 did not decode "%2f", so a deny
 * rule on "/admin/secret" missed "/admin%2fsecret".
 */

const PERCENT_ENCODED = /(?:%[0-9A-Fa-f]{2})+/g;

/**
 * Number of decoding passes: unlike a web server, an application (or the
 * framework it runs on) may decode the path again, so "%252f" can be seen as
 * "/" by the protected resource. Decoding stops as soon as nothing changes, so
 * this bound only applies to deeply nested encodings. Each pass shortens the
 * path, so the work stays linear in the length of the request URI.
 */
const MAX_DECODE_PASSES = 5;

/**
 * A "." or ".." path segment, whatever surrounds it.
 */
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/;

/**
 * Raised when the request URI can not be matched safely against location rules.
 */
export class InvalidUriError extends Error {
  constructor(readonly uri: string) {
    super("Invalid request URI");
    this.name = "InvalidUriError";
  }
}

function assertNoDotSegment(path: string) {
  if (DOT_SEGMENT.test(path)) throw new InvalidUriError(path);
}

/**
 * Percent-decode a path like Perl's uri_unescape(): valid escape sequences are
 * decoded, invalid ones are kept as is and "+" is left untouched.
 */
function unescapeOnce(path: string): string {
  return path.replace(PERCENT_ENCODED, (encoded: string) => {
    try {
      return decodeURIComponent(encoded);
    } catch (_e) {
      // Not valid UTF-8: decode bytes one by one (uri_unescape() returns raw
      // bytes) so that the escapes do not survive decoding
      return encoded.replace(/%([0-9A-Fa-f]{2})/g, (_match, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
    }
  });
}

/**
 * Decode the path until it is stable. A dot segment produced by decoding is
 * rejected: the application may see it even if the raw URI had none.
 */
function unescapePath(path: string): string {
  for (let i = 0; i < MAX_DECODE_PASSES; i++) {
    const decoded = unescapeOnce(path);
    if (decoded === path) break;
    assertNoDotSegment(decoded);
    path = decoded;
  }
  return path;
}

/**
 * Request URI as sent by the client, restricted to its path and query: it
 * identifies the resource for redirections, unlike the canonical URI that is
 * only meant to be matched against rules.
 */
export function rawRequestUri(uri?: string | null): string {
  if (!uri) return "/";
  // Absolute-URI form (RFC 7230 5.3.2): keep only the path and the query
  const path = uri.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, "");
  return path.startsWith("/") ? path : "/";
}

/**
 * @param uri URI to canonicalize
 * @returns canonical URI
 * @throws InvalidUriError if the URI can not be matched safely
 */
export function canonicalUri(uri?: string | null): string {
  if (uri === undefined || uri === null) return "/";

  // Absolute-URI form (RFC 7230 5.3.2): applications only see the path
  let path = uri.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?]*\/?/, "/");

  // An empty path is "/" (RFC 3986 6.2.3)
  if (/^(?:\?|$)/.test(path)) path = "/" + path;

  let query: string | undefined;
  const questionMark = path.indexOf("?");
  if (questionMark >= 0) {
    query = path.slice(questionMark + 1);
    path = path.slice(0, questionMark);
  }

  // Only absolute paths are normalized, others (OPTIONS *, ...) are kept as is
  if (path.startsWith("/")) {
    assertNoDotSegment(path);
    path = unescapePath(path);
    // A "?" here can only come from a decoded "%3f" (the query string was
    // split off the raw URI): keep it encoded, so that rule matching can not
    // mistake it for the query separator
    path = path.replace(/\?/g, "%3F");

    // A path ending with "/" keeps its trailing slash
    const trailingSlash = /\/$/.test(path);
    const segments = path.split(/\/+/).filter((segment) => segment !== "");
    path = "/" + segments.join("/");
    if (trailingSlash && path !== "/") path += "/";
  }

  return query === undefined ? path : `${path}?${query}`;
}

export default canonicalUri;
