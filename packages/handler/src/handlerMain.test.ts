/**
 * Access control tests.
 *
 * The handler decides on a canonical URI (see canonicalUri.ts) and matches
 * location rules case-insensitively (see init.ts): a request must not reach a
 * protected location because its path was encoded or used another case,
 * otherwise a deny rule can be bypassed (CVE-2020-24660). A path whose
 * canonical form differs from the one a Node.js router serves (dot segments,
 * malformed Host) is refused.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import fs from "fs";
import ini from "ini";
import os from "os";
import path from "path";
import request from "supertest";
import { init, run, shutdown } from "./index";

const dataDir = path.join(__dirname, "__testData__");

const VHOST = "test1.example.com";
const SESSION_ID = "dwhosession";
const OTHER_SESSION_ID = "bobsession";
const OIDC_SESSION_ID = "oidcofflinesession";
const KINDLESS_SESSION_ID = "kindlesssession";
const NO_UTIME_SESSION_ID = "noutimesession";
const BAD_UTIME_SESSION_ID = "badutimesession";

let app: express.Express;
let tmpDir: string;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "llng-handler-test-"));

  const iniConf = ini.parse(
    fs.readFileSync(path.join(dataDir, "lemonldap-ng.ini"), "utf-8"),
  );
  iniConf.configuration.dirName = tmpDir;
  // Configuration keys keep their case (a real configuration may use
  // "App.example.com"), the handler must not care
  iniConf["node-handler"].nodeVhosts = "TEST1.EXAMPLE.COM";
  const iniFile = path.join(tmpDir, "lemonldap-ng.ini");
  fs.writeFileSync(iniFile, ini.stringify(iniConf));

  // Rules are tried in order: add a deny rule on a subtree of an accepted one,
  // an anchored path rule, a rule containing a GET parameter and a skip rule
  const conf = JSON.parse(
    fs.readFileSync(path.join(dataDir, "conf-1.json"), "utf-8"),
  );
  conf.locationRules = {
    "TEST1.EXAMPLE.COM": {
      "^/query\\?ok=1$": "deny",
      "^/admin/secret$": "deny",
      "^/admin": "accept",
      "^/public$": "skip",
      ...conf.locationRules[VHOST],
      // The default rule refuses everybody but dwho
      default: "$uid == 'dwho'",
    },
  };
  conf.exportedHeaders = { "TEST1.EXAMPLE.COM": conf.exportedHeaders[VHOST] };
  conf.vhostOptions = {
    "TEST1.EXAMPLE.COM": { aliases: ["Alias.Example.COM"] },
  };
  const sessionsDir = path.join(tmpDir, "sessions");
  fs.writeFileSync(
    path.join(tmpDir, "lmConf-1.json"),
    JSON.stringify(conf).replace(/__SESSIONDIR__/g, sessionsDir),
  );

  fs.mkdirSync(sessionsDir);
  const session = JSON.parse(
    fs.readFileSync(path.join(dataDir, "session.json"), "utf-8"),
  );
  const now = Math.round(Date.now() / 1000);
  session._utime = now;
  session._lastAuthnUTime = now;
  fs.writeFileSync(path.join(sessionsDir, SESSION_ID), JSON.stringify(session));
  fs.writeFileSync(
    path.join(sessionsDir, OTHER_SESSION_ID),
    JSON.stringify({ ...session, uid: "bob", _user: "bob" }),
  );
  // An OIDC offline session kept in the SSO store: the user's attributes,
  // another kind, and an _utime in the future
  fs.writeFileSync(
    path.join(sessionsDir, OIDC_SESSION_ID),
    JSON.stringify({
      ...session,
      _session_kind: "OIDCI",
      _utime: now + 30 * 86400,
    }),
  );
  const { _session_kind: _kind, ...kindless } = session;
  fs.writeFileSync(
    path.join(sessionsDir, KINDLESS_SESSION_ID),
    JSON.stringify(kindless),
  );
  const { _utime: _u, ...noUtime } = session;
  fs.writeFileSync(
    path.join(sessionsDir, NO_UTIME_SESSION_ID),
    JSON.stringify(noUtime),
  );
  fs.writeFileSync(
    path.join(sessionsDir, BAD_UTIME_SESSION_ID),
    JSON.stringify({ ...session, _utime: "soon" }),
  );

  await init({ configStorage: { confFile: iniFile } });

  app = express();
  app.use(run);
  ["/", "/admin/:name", "/public", "/query", "/deny", "/file%2520name"].forEach(
    (route) =>
      app.get(route, (_req: express.Request, res: express.Response) => {
        res.status(200).send("Hello World!");
      }),
  );
});

afterAll(async () => {
  await shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const get = (uri: string, sessionId?: string, host: string = VHOST) => {
  const req = request(app).get(uri).set("Host", host);
  return sessionId ? req.set("Cookie", `lemonldap=${sessionId}`) : req;
};

describe("access control", () => {
  it("redirects unauthenticated requests", async () => {
    const res = await get("/admin/secret");
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^http:\/\/auth\.example\.com\//);
  });

  it("accepts a request on an accepted location", async () => {
    const res = await get("/admin/page", SESSION_ID);
    expect(res.status).toBe(200);
  });

  it("denies a request on a denied location", async () => {
    for (const uri of ["/deny", "/admin/secret", "/%61dmin/secret"]) {
      const res = await get(uri, SESSION_ID);
      expect(res.status, uri).toBe(403);
    }
  });

  it("denies a denied location with an encoded slash", async () => {
    for (const uri of [
      "/admin%2Fsecret",
      "/admin%2fsecret",
      "/admin%252Fsecret",
      "/admin%25252fsecret",
    ]) {
      const res = await get(uri, SESSION_ID);
      expect(res.status, uri).toBe(403);
    }
  });

  it("denies a denied location with another case", async () => {
    for (const uri of ["/ADMIN/SECRET", "/Admin%2fSecret"]) {
      const res = await get(uri, SESSION_ID);
      expect(res.status, uri).toBe(403);
    }
  });

  it("matches an anchored rule against the path only", async () => {
    // "^/admin/secret$" must still deny "/admin/secret?x=1"
    const res = await get("/admin/secret?x=1", SESSION_ID);
    expect(res.status).toBe(403);
  });

  it("matches a rule containing a GET parameter", async () => {
    expect((await get("/query?ok=1", SESSION_ID)).status).toBe(403);
    expect((await get("/query?ok=0", SESSION_ID)).status).toBe(200);
  });

  it("does not let a decoded question mark skip an anchored rule", async () => {
    // "^/public$" only skips "/public": "/public%3Fx" is a path whose only
    // segment is "public?x", it must not be matched as "/public"
    expect((await get("/public")).status).toBe(200);
    expect((await get("/public%3Fx")).status).toBe(302);
    expect((await get("/public%253Fx")).status).toBe(302);
  });
});

describe("default rule", () => {
  it("lets through a user accepted by the default rule", async () => {
    expect((await get("/", SESSION_ID)).status).toBe(200);
  });

  it("answers 403, not 503, to a user refused by the default rule", async () => {
    const res = await get("/", OTHER_SESSION_ID);
    expect(res.status).toBe(403);
  });

  it("answers 403 to a user refused by a location rule", async () => {
    expect((await get("/dwho", OTHER_SESSION_ID)).status).toBe(403);
    expect((await get("/deny", SESSION_ID)).status).toBe(403);
  });
});

describe("session kind and lifetime", () => {
  const toPortal = (res: request.Response) => {
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^http:\/\/auth\.example\.com\//);
  };

  it("refuses a session of another kind than SSO", async () => {
    toPortal(await get("/admin/page", OIDC_SESSION_ID));
  });

  it("accepts a session that does not say its kind", async () => {
    expect((await get("/admin/page", KINDLESS_SESSION_ID)).status).toBe(200);
  });

  it("refuses a session without a valid _utime", async () => {
    toPortal(await get("/admin/page", NO_UTIME_SESSION_ID));
    toPortal(await get("/admin/page", BAD_UTIME_SESSION_ID));
  });
});

describe("malformed requests", () => {
  it("refuses a path with a dot segment", async () => {
    // Node.js routers do not resolve dot segments: "/admin/../public" is
    // routed under "/admin" by Express while a canonicalized path would be
    // "/public", so such requests can not be matched safely
    for (const uri of [
      // Raw ".." and "%2e%2e" segments are normalized client-side by the
      // HTTP client, they are covered by canonicalUri.test.ts
      "/admin/..%2Fpublic",
      "/admin/..%2fpublic",
      "/admin/%2E%2E%2fpublic",
      "/admin/x%252F..%252F..%252Fpublic",
      "/public/..%2Fadmin",
    ]) {
      const res = await get(uri, SESSION_ID);
      expect(res.status, uri).toBe(400);
    }
  });

  it("refuses a dot segment even unauthenticated", async () => {
    const res = await get("/admin/..%2Fpublic");
    expect(res.status).toBe(400);
  });

  it("refuses a Host header containing a path", async () => {
    for (const host of [
      "test1.example.com:443/public?",
      "test1.example.com/admin",
      "test1.example.com?",
      "test1.example.com#",
      "",
    ]) {
      const res = await get("/admin/secret", SESSION_ID, host);
      expect(res.status, host).toBe(400);
    }
  });

  it("accepts a Host header with a port", async () => {
    const res = await get("/admin/secret", SESSION_ID, "test1.example.com:443");
    expect(res.status).toBe(403);
  });

  it("resolves aliases case-insensitively", async () => {
    for (const host of ["alias.example.com", "ALIAS.EXAMPLE.COM"]) {
      expect((await get("/admin/secret", SESSION_ID, host)).status, host).toBe(
        403,
      );
    }
  });

  it("accepts common Host headers", async () => {
    // Docker Compose service names may contain an underscore: not a 400
    expect(
      (await get("/admin/secret", undefined, "my_service:3000")).status,
    ).toBe(302);
    // Host names are case-insensitive and may end with a dot
    for (const host of [
      "TEST1.EXAMPLE.COM",
      "test1.example.com.",
      "TEST1.EXAMPLE.COM.:443",
    ]) {
      expect((await get("/admin/secret", SESSION_ID, host)).status, host).toBe(
        403,
      );
    }
  });
});

describe("redirection", () => {
  it("returns the client to the URI it requested", async () => {
    const res = await get("/file%2520name?x=1");
    expect(res.status).toBe(302);
    const location = res.headers.location ?? "";
    const encoded = location.split("?url=")[1];
    const url = Buffer.from(decodeURIComponent(encoded), "base64").toString();
    expect(url).toBe(`http://${VHOST}/file%2520name?x=1`);
  });
});
