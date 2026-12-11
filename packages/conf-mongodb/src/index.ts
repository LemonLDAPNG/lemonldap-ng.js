import { MongoClient } from "mongodb";
import type {
  AuthMechanism,
  AuthMechanismProperties,
  Collection,
  MongoClientOptions,
  ReadConcernLevel,
  ReadPreferenceMode,
  TagSet,
  W,
} from "mongodb";
import { LLNG_Conf, Conf_Accessor } from "@lemonldap-ng/types";

/**
 * The [configuration] section: `dbName` and `collectionName`, plus the
 * options the Perl backend gives MongoDB::MongoClient, in snake_case as Perl
 * names them or in camelCase.
 */
export type Mongo_Args = {
  dbName?: string;
  collectionName?: string;
  host?: string;
  port?: number | string;
  [key: string]: unknown;
};

/** What MongoConf connects with */
export type Mongo_Connection = {
  url: string;
  options: MongoClientOptions;
  maxTimeMS?: number;
};

// The Perl backend stores a configuration under its number, which may be a
// string or a number
type Stored_Conf = LLNG_Conf & { _id: string | number };

const DEFAULT_PORT = 27017;

const camelCase = (name: string): string =>
  name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** An option, unset when absent or empty, as `key =` in lemonldap-ng.ini */
const option = (args: Mongo_Args, name: string): unknown => {
  // db_name is the database to authenticate against: its camelCase form
  // would be dbName, the database holding the configuration
  const value =
    args[name] ?? (name === "db_name" ? undefined : args[camelCase(name)]);
  return value === "" || value === null ? undefined : value;
};

const toNumber = (name: string, value: unknown): number => {
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n))
    throw new Error(`MongoDB configuration: ${name} is not a number: ${value}`);
  return n;
};

const toBoolean = (name: string, value: unknown): boolean => {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const s = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  throw new Error(`MongoDB configuration: ${name} is not a boolean: ${value}`);
};

const fromJson = (name: string, value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`MongoDB configuration: ${name} is not JSON: ${value}`);
  }
};

/** A hash, as JSON or as the connection string writes it: `KEY:value,...` */
const toProperties = (
  name: string,
  value: unknown,
): AuthMechanismProperties => {
  if (typeof value === "string" && !value.trim().startsWith("{"))
    return Object.fromEntries(
      value.split(",").map((pair) => {
        const at = pair.indexOf(":");
        if (at < 1)
          throw new Error(
            `MongoDB configuration: ${name} is not KEY:value,...: ${value}`,
          );
        return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
      }),
    );
  return fromJson(name, value) as AuthMechanismProperties;
};

/**
 * The URL and options of the Node.js driver for the options of the Perl
 * backend. bson_codec, server_selection_try_once and socket_check_interval_ms
 * have no equivalent there and are ignored.
 */
export function connectionOf(args: Mongo_Args): Mongo_Connection {
  const host = String(option(args, "host") ?? "localhost").trim();
  const portValue = option(args, "port");
  const port =
    portValue === undefined ? DEFAULT_PORT : toNumber("port", portValue);
  // As in Perl, host may be a whole connection string, or a list of hosts
  const url = /^mongodb(\+srv)?:\/\//.test(host)
    ? host
    : "mongodb://" +
      host
        .split(",")
        .map((h) => h.trim())
        .map((h) => (/:\d+$/.test(h) ? h : `${h}:${port}`))
        .join(",") +
      "/";

  const options: MongoClientOptions = {};
  const read = (name: string, apply: (value: unknown) => void): void => {
    const value = option(args, name);
    if (value !== undefined) apply(value);
  };
  const username = option(args, "username");
  const password = option(args, "password");
  if (username !== undefined)
    options.auth = {
      username: String(username),
      ...(password === undefined ? {} : { password: String(password) }),
    };
  read("db_name", (v) => (options.authSource = String(v)));
  read(
    "auth_mechanism",
    (v) => (options.authMechanism = String(v) as AuthMechanism),
  );
  read(
    "auth_mechanism_properties",
    (v) =>
      (options.authMechanismProperties = toProperties(
        "auth_mechanism_properties",
        v,
      )),
  );
  read(
    "connect_timeout_ms",
    (v) => (options.connectTimeoutMS = toNumber("connect_timeout_ms", v)),
  );
  read(
    "heartbeat_frequency_ms",
    (v) =>
      (options.heartbeatFrequencyMS = toNumber("heartbeat_frequency_ms", v)),
  );
  read("j", (v) => (options.journal = toBoolean("j", v)));
  read(
    "local_threshold_ms",
    (v) => (options.localThresholdMS = toNumber("local_threshold_ms", v)),
  );
  read(
    "read_pref_mode",
    (v) => (options.readPreference = String(v) as ReadPreferenceMode),
  );
  read(
    "read_pref_tag_sets",
    (v) =>
      (options.readPreferenceTags = fromJson(
        "read_pref_tag_sets",
        v,
      ) as TagSet[]),
  );
  read("replica_set_name", (v) => (options.replicaSet = String(v)));
  read(
    "server_selection_timeout_ms",
    (v) =>
      (options.serverSelectionTimeoutMS = toNumber(
        "server_selection_timeout_ms",
        v,
      )),
  );
  read(
    "socket_timeout_ms",
    (v) => (options.socketTimeoutMS = toNumber("socket_timeout_ms", v)),
  );
  // Perl also takes a hash of SSL options: it turns TLS on
  read(
    "ssl",
    (v) => (options.tls = typeof v === "object" ? true : toBoolean("ssl", v)),
  );
  // A number of nodes, or a tag such as "majority"
  read(
    "w",
    (v) =>
      (options.w = (
        /^\d+$/.test(String(v).trim()) ? Number(v) : String(v)
      ) as W),
  );
  read("wtimeout", (v) => (options.wtimeoutMS = toNumber("wtimeout", v)));
  read(
    "read_concern_level",
    (v) => (options.readConcernLevel = String(v) as ReadConcernLevel),
  );
  const maxTime = option(args, "max_time_ms");
  return {
    url,
    options,
    ...(maxTime === undefined
      ? {}
      : { maxTimeMS: toNumber("max_time_ms", maxTime) }),
  };
}

class MongoConf implements Conf_Accessor {
  colName: string;
  client: MongoClient;
  col: Collection<Stored_Conf>;
  maxTimeMS?: number;

  constructor(args: Mongo_Args) {
    const { url, options, maxTimeMS } = connectionOf(args);
    this.colName = args.collectionName || "configuration";
    this.maxTimeMS = maxTimeMS;
    // The driver connects on the first query, and again after a failure: a
    // server down at startup fails the queries made meanwhile, not the process
    this.client = new MongoClient(url, options);
    this.col = this.client
      .db(args.dbName || "llConfDB")
      .collection<Stored_Conf>(this.colName);
  }

  private queryOptions(): { maxTimeMS?: number } {
    return this.maxTimeMS === undefined ? {} : { maxTimeMS: this.maxTimeMS };
  }

  /** The configuration numbers, in numeric order as in Perl */
  async available(): Promise<number[]> {
    const ids = await this.col.distinct("_id", {}, this.queryOptions());
    return ids
      .map((id) => (typeof id === "number" ? id : parseInt(String(id), 10)))
      .filter((id) => Number.isFinite(id))
      .sort((a, b) => a - b);
  }

  async lastCfg(): Promise<number> {
    const all = await this.available();
    // @ts-ignore: undefined without any configuration, as before
    return all.pop();
  }

  async load(cfgNum: number, _fields: string[] = []): Promise<LLNG_Conf> {
    const res = await this.col.findOne(
      { _id: { $in: [cfgNum.toString(), cfgNum] } },
      this.queryOptions(),
    );
    if (res === null) return Promise.reject("No configuration found");
    Object.keys(res).forEach((k) => {
      const v = res[k];
      if (typeof v === "string" && v.match(/^{/)) {
        res[k] = JSON.parse(v);
      }
    });
    return res as LLNG_Conf;
  }

  store(_conf: LLNG_Conf) {
    return new Promise<boolean>((resolve, reject) => {
      reject("Not yet implemented");
    });
  }

  close(): Promise<void> {
    return this.client.close();
  }
}

export default MongoConf;
