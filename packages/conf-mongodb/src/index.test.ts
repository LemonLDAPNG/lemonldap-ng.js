import { MongoClient } from "mongodb";
import MongoConf, { connectionOf } from "./index";

describe("connectionOf", () => {
  test("defaults to localhost, without options", () => {
    expect(connectionOf({})).toEqual({
      url: "mongodb://localhost:27017/",
      options: {},
    });
  });

  test("an unset option, absent or empty, adds nothing", () => {
    const args = { host: "db", port: "", ssl: "", w: undefined };
    expect(connectionOf(args)).toEqual({
      url: "mongodb://db:27017/",
      options: {},
    });
    // The URL used to carry every unset option as name=undefined
    expect(() => new MongoConf(args)).not.toThrow();
  });

  test("builds the URL from host and port", () => {
    expect(connectionOf({ host: "db", port: "27018" }).url).toBe(
      "mongodb://db:27018/",
    );
    expect(connectionOf({ host: "a:1, b", port: 2 }).url).toBe(
      "mongodb://a:1,b:2/",
    );
    expect(connectionOf({ host: "[::1]" }).url).toBe("mongodb://[::1]:27017/");
  });

  test("takes a connection string as host, as Perl does", () => {
    for (const host of [
      "mongodb://u:p@a,b/?replicaSet=rs",
      "mongodb+srv://cluster.example.com/",
    ])
      expect(connectionOf({ host, port: 1 }).url).toBe(host);
  });

  test("gives the driver the Perl options, under its names", () => {
    expect(
      connectionOf({
        username: "llng",
        password: "secret",
        db_name: "admin",
        auth_mechanism: "SCRAM-SHA-256",
        connect_timeout_ms: "1000",
        heartbeat_frequency_ms: "2000",
        j: "1",
        local_threshold_ms: "15",
        max_time_ms: "500",
        read_pref_mode: "secondaryPreferred",
        read_pref_tag_sets: '[{"dc":"east"},{}]',
        replica_set_name: "rs0",
        server_selection_timeout_ms: "3000",
        socket_timeout_ms: "4000",
        ssl: "true",
        w: "majority",
        wtimeout: "5000",
        read_concern_level: "majority",
      }),
    ).toEqual({
      url: "mongodb://localhost:27017/",
      maxTimeMS: 500,
      options: {
        auth: { username: "llng", password: "secret" },
        authSource: "admin",
        authMechanism: "SCRAM-SHA-256",
        connectTimeoutMS: 1000,
        heartbeatFrequencyMS: 2000,
        journal: true,
        localThresholdMS: 15,
        readPreference: "secondaryPreferred",
        readPreferenceTags: [{ dc: "east" }, {}],
        replicaSet: "rs0",
        serverSelectionTimeoutMS: 3000,
        socketTimeoutMS: 4000,
        tls: true,
        w: "majority",
        wtimeoutMS: 5000,
        readConcernLevel: "majority",
      },
    });
  });

  test("reads camelCase names too, but not dbName as db_name", () => {
    expect(
      connectionOf({
        dbName: "llConfDB",
        connectTimeoutMs: 10,
        replicaSetName: "rs",
        w: 2,
        ssl: 0,
      }).options,
    ).toEqual({ connectTimeoutMS: 10, replicaSet: "rs", w: 2, tls: false });
  });

  test("reads auth_mechanism_properties as KEY:value or JSON", () => {
    expect(
      connectionOf({ auth_mechanism_properties: "SERVICE_NAME:mongo, X:y" })
        .options.authMechanismProperties,
    ).toEqual({ SERVICE_NAME: "mongo", X: "y" });
    expect(
      connectionOf({ auth_mechanism_properties: '{"SERVICE_NAME":"m"}' })
        .options.authMechanismProperties,
    ).toEqual({ SERVICE_NAME: "m" });
  });

  test("ignores the Perl options the driver has no equivalent for", () => {
    expect(
      connectionOf({
        bson_codec: "x",
        server_selection_try_once: "1",
        socket_check_interval_ms: "5",
      }).options,
    ).toEqual({});
  });

  test("refuses a value it cannot read", () => {
    expect(() => connectionOf({ port: "abc" })).toThrow(/port/);
    expect(() => connectionOf({ j: "maybe" })).toThrow(/j/);
    expect(() => connectionOf({ read_pref_tag_sets: "[" })).toThrow(
      /read_pref_tag_sets/,
    );
    expect(() => connectionOf({ auth_mechanism_properties: "x" })).toThrow(
      /auth_mechanism_properties/,
    );
  });
});

// Against a server: LLNG_MONGODB_HOST=127.0.0.1:27017 npx vitest run
const host = process.env.LLNG_MONGODB_HOST;

describe.skipIf(!host)("MongoConf with a server", () => {
  const dbName = `llng_conf_test_${process.pid}`;
  let client: MongoClient;
  let conf: MongoConf;

  beforeAll(async () => {
    client = await new MongoClient(`mongodb://${host}/`).connect();
    // As Perl stores them: _id a string or a number, hashes as JSON
    await client
      .db(dbName)
      .collection<{ _id: string | number; [key: string]: unknown }>(
        "configuration",
      )
      .insertMany([
        { _id: "2", cfgNum: 2 },
        { _id: "10", cfgNum: 10, locationRules: '{"default":"accept"}' },
        { _id: 9, cfgNum: 9 },
      ]);
    conf = new MongoConf({ host, dbName, max_time_ms: "5000" });
  });

  afterAll(async () => {
    await conf?.close();
    await client?.db(dbName).dropDatabase();
    await client?.close();
  });

  test("lists the configurations in numeric order", async () => {
    expect(await conf.available()).toEqual([2, 9, 10]);
    expect(await conf.lastCfg()).toBe(10);
  });

  test("loads one, stored under a string or a number", async () => {
    expect(await conf.load(10)).toEqual({
      _id: "10",
      cfgNum: 10,
      locationRules: { default: "accept" },
    });
    expect(await conf.load(9)).toEqual({ _id: 9, cfgNum: 9 });
    await expect(conf.load(3)).rejects.toBe("No configuration found");
  });

  test("fails a query, not the process, while the server is unreachable", async () => {
    const down = new MongoConf({
      host: "127.0.0.1",
      port: 1,
      server_selection_timeout_ms: "200",
    });
    await expect(down.available()).rejects.toThrow();
    await down.close();
  });
});
