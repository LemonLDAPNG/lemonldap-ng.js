/**
 * Tests for canonicalUri(), the port of
 * Lemonldap::NG::Handler::Main::canonicalUri().
 *
 * Location rules are matched against the canonical URI: the path must be
 * decoded and normalized like web servers and applications do before routing
 * requests, otherwise rules can be bypassed with an encoded URL
 * (CVE-2020-24660).
 */

import { describe, expect, it } from "vitest";
import { canonicalUri, InvalidUriError, rawRequestUri } from "./canonicalUri";

const tests: [string | null | undefined, string][] = [
  // URI, canonical URI
  ["/", "/"],
  ["/mysession", "/mysession"],
  ["/index.php", "/index.php"],

  // Percent-encoded characters
  ["/mysess%69on", "/mysession"],
  ["/my%73ession", "/mysession"],
  ["/%6dysession", "/mysession"],
  ["/%6Dysession", "/mysession"],
  ["/caf%C3%A9", "/café"],

  // Encoded slashes and duplicate slashes
  ["/x%2Fy", "/x/y"],
  ["/%2Fmysession", "/mysession"],
  ["//mysession", "/mysession"],
  ["/foo//bar", "/foo/bar"],
  ["/a%2F", "/a/"],

  // A Node.js application may decode the path more than once
  ["/x%252Fy", "/x/y"],
  ["/%252Fmysession", "/mysession"],
  ["/x%25252Fy", "/x/y"],
  ["/x%2525252Fy", "/x/y"],
  ["/100%25", "/100%"],
  ["/a%2525b", "/a%b"],

  // A decoded "?" stays encoded: it is not the query separator
  ["/public%3Fx", "/public%3Fx"],
  ["/public%253Fx", "/public%3Fx"],
  ["/a%3Fb?c=1", "/a%3Fb?c=1"],

  // Query string is not decoded (rules can contain GET parameters)
  ["/index.php?logout=1", "/index.php?logout=1"],
  ["/foo?url=%2Fbar%20baz", "/foo?url=%2Fbar%20baz"],
  ["/f%6Fo?x=%2F", "/foo?x=%2F"],

  // Absolute-URI form: applications only see the path
  ["http://app.example.com/my%73ession?a=1", "/mysession?a=1"],
  ["http://app.example.com", "/"],
  ["http://app.example.com?a=1", "/?a=1"],

  // An empty path is "/"
  ["", "/"],
  ["?a=1", "/?a=1"],
  [undefined, "/"],
  [null, "/"],

  // Invalid escape sequences and '+' are kept as is
  ["/100%", "/100%"],
  ["/a+b", "/a+b"],

  // Non absolute paths are not normalized
  ["*", "*"],
];

/*
 * Node.js routers do not normalize dot segments, so a path the handler only
 * reaches by removing them is a path the application does not serve: it must
 * be refused instead of matched against rules.
 */
const dotSegments = [
  "/.",
  "/..",
  "/./mysession",
  "/../foo",
  "/foo/../mysession",
  "/a/b/./c/../d",
  "/a/b/..",
  "/a/b/.",
  "/a/%2E",
  "/admin/..%2Fpublic",
  "/admin/%2e%2e/public",
  "/admin/%2E%2E%2fpublic",
  "/admin/x%252F..%252F..%252Fpublic",
  "/%252e%252e/foo",
];

describe("canonicalUri", () => {
  it.each(tests)("canonicalUri(%j)", (uri, expected) => {
    expect(canonicalUri(uri)).toBe(expected);
  });

  it.each(dotSegments)("refuses the dot segment in %s", (uri) => {
    expect(() => canonicalUri(uri)).toThrow(InvalidUriError);
  });
});

describe("rawRequestUri", () => {
  it.each([
    ["/", "/"],
    ["/admin/secret?x=1", "/admin/secret?x=1"],
    ["/a%3Fb", "/a%3Fb"],
    ["/a%23b", "/a%23b"],
    ["/file%2520name", "/file%2520name"],
    ["http://app.example.com/a%20b?c=1", "/a%20b?c=1"],
    ["http://app.example.com", "/"],
    [undefined, "/"],
    [null, "/"],
  ])("rawRequestUri(%j)", (uri, expected) => {
    expect(rawRequestUri(uri)).toBe(expected);
  });
});

/*
 * The handler compiles location rules with the "i" flag (see init.ts), so the
 * same expression is used here to check the access decision.
 */
const rules: [string, string][] = [
  ["^/admin/secret", "deny"],
  ["^/admin", "accept"],
  ["^", "accept"],
];

const decision = (uri: string) =>
  rules.find(([source]) =>
    new RegExp(source, "i").test(canonicalUri(uri)),
  )?.[1];

describe("access decision", () => {
  it.each([
    "/admin/secret",
    "/admin%2fsecret",
    "/admin%2Fsecret",
    "/admin%252fsecret",
    "/admin%25252fsecret",
    "/%61dmin/secret",
    "/ADMIN/SECRET",
    "/Admin%2FSecret",
  ])("denies %s", (uri) => {
    expect(decision(uri)).toBe("deny");
  });

  it.each(["/admin/page", "/admin/", "/other", "/"])("accepts %s", (uri) => {
    expect(decision(uri)).toBe("accept");
  });
});
