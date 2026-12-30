/**
 * Exported headers tell the application who the user is: a client must not be
 * able to set them itself. Node.js stores the received headers in lower case,
 * and Express reads them that way with req.get().
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

let app: express.Express;
let tmpDir: string;
let cfgNum: number;

/** Save a configuration, built from the test one */
const saveConf = (change: { [key: string]: unknown }) => {
  cfgNum++;
  const conf = JSON.parse(
    fs
      .readFileSync(path.join(dataDir, "conf-1.json"), "utf-8")
      .replace(/__SESSIONDIR__/g, path.join(tmpDir, "sessions")),
  );
  conf.exportedHeaders = { [VHOST]: conf.exportedHeaders[VHOST] };
  fs.writeFileSync(
    path.join(tmpDir, `lmConf-${cfgNum}.json`),
    JSON.stringify({ ...conf, ...change, cfgNum }),
  );
};

const start = async (change: { [key: string]: unknown }) => {
  saveConf(change);
  await init({
    configStorage: { confFile: path.join(tmpDir, "lemonldap-ng.ini") },
  });
};

const get = (uri: string) =>
  request(app)
    .get(uri)
    .set("Host", VHOST)
    .set("Cookie", `lemonldap=${SESSION_ID}`);

beforeEach(() => {
  cfgNum = 0;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "llng-handler-reload-"));
  const iniConf = ini.parse(
    fs.readFileSync(path.join(dataDir, "lemonldap-ng.ini"), "utf-8"),
  );
  iniConf.configuration.dirName = tmpDir;
  iniConf["node-handler"].nodeVhosts = VHOST;
  fs.writeFileSync(
    path.join(tmpDir, "lemonldap-ng.ini"),
    ini.stringify(iniConf),
  );

  const session = JSON.parse(
    fs.readFileSync(path.join(dataDir, "session.json"), "utf-8"),
  );
  session._utime = session._lastAuthnUTime = Math.round(Date.now() / 1000);
  fs.mkdirSync(path.join(tmpDir, "sessions"));
  fs.writeFileSync(
    path.join(tmpDir, "sessions", SESSION_ID),
    JSON.stringify(session),
  );

  app = express();
  app.use(run);
  // What an application can read, whatever the way it does it
  app.use((req: express.Request, res: express.Response) => {
    res.status(200).json({
      get: req.get("Auth-User") ?? null,
      exact: req.headers["Auth-User"] ?? null,
      distinct: req.headersDistinct["auth-user"] ?? null,
      names: Object.keys(req.headers),
      raw: req.rawHeaders,
    });
  });
});

afterEach(async () => {
  await shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("exported headers", () => {
  it("can be read with any case", async () => {
    await start({});
    const { body } = await get("/");
    expect(body.get).toBe("dwho");
    expect(body.exact).toBe("dwho");
    expect(body.distinct).toEqual(["dwho"]);
  });

  it.each(["Auth-User", "auth-user", "AUTH-USER", "Auth_User"])(
    "replace the header %s sent by the client",
    async (name) => {
      await start({});
      const res = await get("/").set(name, "admin");
      expect(res.status).toBe(200);
      expect(res.body.get).toBe("dwho");
      expect(res.body.exact).toBe("dwho");
      expect(res.body.distinct).toEqual(["dwho"]);
      expect(res.body.raw).not.toContain("admin");
      expect(
        res.body.names.filter((k: string) => /^auth[-_]user$/i.test(k)),
      ).toEqual(["Auth-User"]);
    },
  );

  it("replace a client header when the configuration is in lower case", async () => {
    await start({ exportedHeaders: { [VHOST]: { "auth-user": "$uid" } } });
    const { body } = await get("/").set("Auth-User", "admin");
    expect(body.get).toBe("dwho");
    expect(body.distinct).toEqual(["dwho"]);
  });

  it("drop the client header of each key when two differ by their case", async () => {
    await start({
      exportedHeaders: {
        "Test1.example.com": { "Auth-User": "$uid" },
        [VHOST]: { "Auth-Mail": "$mail" },
      },
    });
    const { body } = await get("/").set("Auth-User", "admin");
    expect(body.get).toBeNull();
    expect(body.raw).not.toContain("admin");
  });

  it("replace a client header when the session has no value", async () => {
    await start({ exportedHeaders: { [VHOST]: { "Auth-User": "$missing" } } });
    const { body } = await get("/").set("Auth-User", "admin");
    expect(body.get).toBeNull();
    expect(body.raw).not.toContain("admin");
  });

  it("drop the client header when they cannot be computed", async () => {
    await start({
      exportedHeaders: { [VHOST]: { "Auth-User": "$missing.name" } },
    });
    const res = await get("/").set("Auth-User", "admin");
    expect(res.status).toBe(200);
    expect(res.body.get).toBeNull();
    expect(res.body.exact).toBeNull();
    expect(res.body.raw).not.toContain("admin");
  });

  it("are dropped from a request on a skipped location", async () => {
    await start({
      locationRules: { [VHOST]: { "^/public": "skip", default: "accept" } },
    });
    const res = await request(app)
      .get("/public")
      .set("Host", VHOST)
      .set("Auth-User", "admin");
    expect(res.status).toBe(200);
    expect(res.body.get).toBeNull();
    expect(res.body.raw).not.toContain("admin");
  });

  it.each(["Lm-Remote-User", "Headername9", "Headervalue1"])(
    "do not let the client set %s",
    async (name) => {
      await start({});
      const { body } = await get("/").set(name, "forged");
      expect(body.raw).not.toContain("forged");
      expect(body.names).not.toContain(name.toLowerCase());
    },
  );

  it("leave the other client headers untouched", async () => {
    await start({});
    const { body } = await get("/").set("X-Custom", "kept");
    expect(body.names).toContain("x-custom");
    expect(body.raw).toContain("kept");
  });
});
