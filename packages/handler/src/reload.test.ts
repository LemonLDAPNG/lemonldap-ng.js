/**
 * Configuration reload: once reloaded, the handler must behave as if it had
 * just been started with the new configuration. The first matching rule wins,
 * so a rule kept from the previous configuration would hide the new one.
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
const OTHER_VHOST = "test2.example.com";
const SESSION_ID = "dwhosession";

let app: express.Express;
let handler: Awaited<ReturnType<typeof init>>;
let tmpDir: string;
let cfgNum: number;

/** Save a new configuration, built from the test one */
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
  handler = await init({
    configStorage: { confFile: path.join(tmpDir, "lemonldap-ng.ini") },
  });
};

const reload = (change: { [key: string]: unknown }) => {
  saveConf(change);
  return handler.reload();
};

const get = (uri: string, host: string = VHOST) =>
  request(app)
    .get(uri)
    .set("Host", host)
    .set("Cookie", `lemonldap=${SESSION_ID}`);

const status = async (uri: string, host?: string) =>
  (await get(uri, host)).status;

beforeEach(() => {
  cfgNum = 0;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "llng-handler-reload-"));
  const iniConf = ini.parse(
    fs.readFileSync(path.join(dataDir, "lemonldap-ng.ini"), "utf-8"),
  );
  iniConf.configuration.dirName = tmpDir;
  iniConf["node-handler"].nodeVhosts = `${VHOST}, ${OTHER_VHOST}`;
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
  app.use((req: express.Request, res: express.Response) => {
    res.status(200).json(req.headers);
  });
});

afterEach(async () => {
  await shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("location rules after a reload", () => {
  it("applies a rule that becomes stricter", async () => {
    await start({
      locationRules: { [VHOST]: { "^/admin": "accept", default: "accept" } },
    });
    expect(await status("/admin")).toBe(200);
    await reload({
      locationRules: { [VHOST]: { "^/admin": "deny", default: "accept" } },
    });
    expect(await status("/admin")).toBe(403);
  });

  it("protects again a location that was skipped", async () => {
    await start({
      locationRules: { [VHOST]: { "^/admin": "skip", default: "accept" } },
    });
    expect((await request(app).get("/admin").set("Host", VHOST)).status).toBe(
      200,
    );
    await reload({
      locationRules: { [VHOST]: { "^/admin": "accept", default: "accept" } },
    });
    expect((await request(app).get("/admin").set("Host", VHOST)).status).toBe(
      302,
    );
  });

  it("forgets a removed rule", async () => {
    await start({
      locationRules: { [VHOST]: { "^/admin": "accept", default: "deny" } },
    });
    expect(await status("/admin")).toBe(200);
    await reload({ locationRules: { [VHOST]: { default: "deny" } } });
    expect(await status("/admin")).toBe(403);
  });

  it("does not pile up rules", async () => {
    const conf = {
      locationRules: { [VHOST]: { "^/admin": "deny", default: "accept" } },
    };
    await start(conf);
    await reload(conf);
    await reload(conf);
    expect(handler.tsv.locationRegexp[VHOST]).toHaveLength(1);
    expect(handler.tsv.locationCondition[VHOST]).toHaveLength(1);
    expect(handler.tsv.locationProtection[VHOST]).toHaveLength(1);
    expect(handler.tsv.locationCount[VHOST]).toBe(1);
  });

  it("refuses a virtual host removed from the configuration", async () => {
    await start({
      locationRules: {
        [VHOST]: { default: "accept" },
        [OTHER_VHOST]: { default: "accept" },
      },
    });
    expect(await status("/", OTHER_VHOST)).toBe(200);
    await reload({ locationRules: { [VHOST]: { default: "accept" } } });
    expect(await status("/", OTHER_VHOST)).toBe(503);
    expect(await status("/")).toBe(200);
  });

  it("keeps the whole previous rules when the new ones are invalid", async () => {
    await start({ locationRules: { [VHOST]: { default: "deny" } } });
    await expect(
      reload({
        locationRules: { [VHOST]: { "^/other": "accept", "^/(": "deny" } },
      }),
    ).rejects.toBeDefined();
    expect(handler.tsv.locationRegexp[VHOST]).toHaveLength(0);
    expect(await status("/other")).toBe(403);
    expect(await status("/")).toBe(403);
  });

  it("keeps the rules of two keys that differ by their case", async () => {
    const conf = {
      locationRules: {
        "Test1.example.com": { "^/admin": "deny" },
        [VHOST]: { "^/other": "deny", default: "accept" },
      },
    };
    await start(conf);
    expect(await status("/admin")).toBe(403);
    await reload(conf);
    expect(await status("/admin")).toBe(403);
    expect(await status("/other")).toBe(403);
    expect(handler.tsv.locationRegexp[VHOST]).toHaveLength(2);
  });
});

describe("other virtual host settings after a reload", () => {
  it("replaces the exported headers", async () => {
    await start({
      exportedHeaders: { [VHOST]: { "Auth-User": "$uid", "Auth-Cn": "$cn" } },
    });
    expect((await get("/")).body["Auth-Cn"]).toBe("Doctor Who");
    await reload({ exportedHeaders: { [VHOST]: { "Auth-User": "$mail" } } });
    const { body } = await get("/");
    expect(body["Auth-User"]).toBe("dwho@badwolf.org");
    expect(body["Auth-Cn"]).toBeUndefined();
    expect(handler.tsv.headerList[VHOST]).toEqual(["Auth-User"]);
  });

  it("no longer exports the headers of a virtual host without any", async () => {
    await start({ exportedHeaders: { [VHOST]: { "Auth-User": "$uid" } } });
    expect((await get("/")).body["Auth-User"]).toBe("dwho");
    await reload({ exportedHeaders: {} });
    expect((await get("/")).body["Auth-User"]).toBeUndefined();
  });

  it("accepts headers for a virtual host that has no longer any rule", async () => {
    const exportedHeaders = {
      [VHOST]: { "Auth-User": "$uid" },
      [OTHER_VHOST]: { "Auth-User": "$uid" },
    };
    await start({ exportedHeaders });
    await reload({
      exportedHeaders,
      locationRules: { [VHOST]: { default: "deny" } },
    });
    expect(await status("/")).toBe(403);
    expect(await status("/", OTHER_VHOST)).toBe(503);
  });

  it("forgets a removed alias", async () => {
    await start({ vhostOptions: { [VHOST]: { aliases: ["a.example.com"] } } });
    expect(await status("/", "a.example.com")).toBe(200);
    await reload({ vhostOptions: { [VHOST]: {} } });
    expect(await status("/", "a.example.com")).toBe(503);
  });

  it("leaves maintenance mode when the option is removed", async () => {
    await start({ maintenance: 1 });
    expect(await status("/")).toBe(503);
    await reload({});
    expect(await status("/")).toBe(200);
  });

  it("honours the maintenance of a virtual host without the global option", async () => {
    const vhostOptions = { [VHOST]: { vhostMaintenance: 1 } };
    await start({ maintenance: 0, vhostOptions });
    expect(await status("/")).toBe(503);
    await reload({ vhostOptions });
    expect(await status("/")).toBe(503);
  });

  it("keeps the sessions and rules when the new session storage cannot be opened", async () => {
    await start({
      locationRules: { [VHOST]: { "^/admin": "deny", default: "accept" } },
    });
    await expect(
      reload({
        globalStorage: "Apache::Session::Missing",
        locationRules: { [VHOST]: { default: "accept" } },
      }),
    ).rejects.toMatch(/session storage/);
    expect(await status("/")).toBe(200);
    expect(await status("/admin")).toBe(403);
  }, 3000);

  it("stays in maintenance when the new configuration is invalid", async () => {
    await start({ maintenance: 1 });
    await expect(
      reload({ locationRules: { [VHOST]: { "^/(": "deny" } } }),
    ).rejects.toBeDefined();
    expect(await status("/")).toBe(503);
  });
});
