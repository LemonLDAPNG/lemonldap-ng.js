import Conf from "@lemonldap-ng/conf";
import Session from "@lemonldap-ng/session";
import SafeLib from "@lemonldap-ng/safelib";
import Logger from "@lemonldap-ng/logger";
import {
  LocalConf,
  LLNG_Conf,
  LLNG_Session,
  IniSection_NodeHandler,
  LLNG_Logger,
} from "@lemonldap-ng/types";
import type {
  BrokerMessage,
  MessageBrokerOptions,
} from "@lemonldap-ng/message-broker";
import vm from "vm";
import crypto from "crypto";
import RE2 from "re2";
import { TSV } from "./tsv";
import { processMessage, MsgActionHandler } from "./msgActions";

const condMatch = new RE2("^logout(?:_sso|_app|_app_sso|)(?:s+(.*))?$", "i");

type handlerConf = LocalConf & {
  nodeVhosts?: string;
  [k: string]: any;
};

export type Handler_Args = {
  configStorage?: LocalConf | undefined;
  type?: string | undefined;
  [key: string]: string | number | boolean | object | undefined;
};

let sid = 0;

const requiredFields = [
  "cda",
  "cookieExpiration",
  "cipher",
  "cookieName",
  "customFunctions",
  "httpOnly",
  "securedCookie",
  "timeout",
  "timeoutActivity",
  "useRedirectOnError",
  "useRedirectOnForbidden",
  "whatToTrace",
  "loopBackUrl",
  "handlerInternalCache",
  "authChoiceAuthBasic",
  "authChoiceParam",
];

/**
 * Default message broker options
 */
const DEFAULT_CHECK_TIME = 600; // seconds
const MIN_CHECK_INTERVAL_MS = 1000; // minimum 1 second
const DEFAULT_EVENT_QUEUE = "llng-events";
const DEFAULT_STATUS_QUEUE = "llng-status";

abstract class HandlerInit implements MsgActionHandler {
  confAcc: Conf;
  localConf: handlerConf;
  // @ts-ignore: defined later
  sessionAcc: Session;
  vhostList: string[];
  safe: { [vhost: string]: SafeLib } = {};
  tsv: TSV;
  // @ts-ignore: defined later
  userLogger: LLNG_Logger;

  /* Message Broker properties */
  private eventLoopInterval: ReturnType<typeof setInterval> | null = null;
  private lastConfigCheck: number = 0;

  constructor(args: Handler_Args) {
    // @ts-ignore: some values will be initialized later
    this.tsv = {
      defaultCondition: {},
      defaultProtection: {},
      forgeHeaders: {},
      headerList: {},
      https: {},
      locationCondition: {},
      locationCount: {},
      locationProtection: {},
      locationRegexp: {},
      maintenance: {},
      port: {},
      portal: () => "",
      vhostAlias: {},
      eventQueueName: DEFAULT_EVENT_QUEUE,
      statusQueueName: DEFAULT_STATUS_QUEUE,
      checkMsg: 0,
      checkTime: DEFAULT_CHECK_TIME,
    };
    this.localConf = args;
    if (!args.configStorage) args.configStorage = {};
    args.configStorage.localStorage ||
      (args.configStorage.localStorage = args.localStorage);
    args.configStorage.localStorageOptions ||
      (args.configStorage.localStorageOptions = args.localStorageOptions);
    this.confAcc = new Conf(args.configStorage);
    const handlerConf = this.confAcc.getLocalConf("handler", true);
    const nodeHandlerConf = <IniSection_NodeHandler>(
      this.confAcc.getLocalConf("node-handler", false)
    );
    [handlerConf, nodeHandlerConf].forEach((iniSection) => {
      Object.keys(iniSection).forEach((k: string) => {
        if (!this.localConf) throw new Error("undef");
        if (this.localConf[k] === undefined) this.localConf[k] = iniSection[k];
      });
    });
    if (this.localConf.nodeVhosts === undefined)
      // istanbul ignore next
      throw new Error("No Virtualhosts configured for Node.js");
    // Virtual host names are case-insensitive: keep them lower case, as the
    // Host header is normalized the same way in resolveAlias()
    this.vhostList = this.localConf.nodeVhosts
      .split(/[,\s]+/)
      .map((vhost: string) => vhost.toLowerCase());
  }

  reload() {
    return new Promise<boolean>((resolve, reject) => {
      const ucFirst = (s: string) => {
        return s.charAt(0).toUpperCase() + s.slice(1);
      };
      this.confAcc.ready.then(() => {
        this.confAcc
          .getConf({})
          .then((conf: LLNG_Conf) => {
            requiredFields.forEach((k) => {
              // @ts-ignore: all fields not declared
              this.tsv[k] = conf[k];
            });
            // Compute keyH for AuthBasic session ID generation
            if (conf.key) {
              this.tsv.keyH = crypto
                .createHash("sha256")
                .update(conf.key)
                .digest("hex");
            }
            Object.keys(this.localConf).forEach((k) => {
              conf[k] = this.localConf[k];
            });
            if (!conf.portal) throw new Error("portal should be defined");
            //if ( conf.portal.match(/[\$\(&\|"']/) ) {
            //  this.tsv.portal = self.conditionSubs(conf.portal)[0];
            //} else {
            this.tsv.portal = () => conf.portal;
            //}

            /**
             * Sessions storage initialization
             */

            if (!conf["globalStorage"] || !conf["globalStorageOptions"])
              // istanbul ignore next
              throw new Error("Missing session storage configuration");
            this.tsv.sessionStorageModule = conf["globalStorage"];
            this.tsv.sessionStorageOptions = conf["globalStorageOptions"];
            let sessionAcc: Session;
            try {
              sessionAcc = new Session({
                storageModule: conf["globalStorage"],
                storageModuleOptions: conf["globalStorageOptions"],
              });
              // The result is read once the rules are loaded: if one of them is
              // invalid, nobody reads it and a failure here must not stop the
              // process as an unhandled rejection
              sessionAcc.ready.catch(() => {});
            } catch (e) {
              // istanbul ignore next
              throw new Error(`Unable to load session module: ${e}`, {
                cause: e,
              });
            }

            /**
             * OIDC/OAuth2 initialization (used by the OAuth2 handler type)
             */

            // Access token sessions are stored apart only when oidcStorage is
            // set, else they share the global storage
            if (conf.oidcStorage) {
              this.tsv.oidcStorageModule = conf.oidcStorage;
              this.tsv.oidcStorageOptions = conf.oidcStorageOptions || {};
            } else {
              this.tsv.oidcStorageModule = conf["globalStorage"];
              this.tsv.oidcStorageOptions = conf["globalStorageOptions"];
            }

            // Keep the client id of each relying party, exposed to rules and
            // headers as $_clientId
            this.tsv.oauth2Options = {};
            Object.keys(conf.oidcRPMetaDataOptions || {}).forEach(
              (rp: string) => {
                const clientId =
                  conf.oidcRPMetaDataOptions[rp]?.oidcRPMetaDataOptionsClientID;
                // @ts-ignore: oauth2Options has just been initialized
                if (clientId) this.tsv.oauth2Options[rp] = { clientId };
              },
            );

            /**
             * Virtual hosts initialization
             *
             * Options, rules, headers and aliases are built apart, then replace the
             * previous ones all at once: a reload must not keep anything from
             * the previous configuration (the first matching rule wins, an old
             * rule would hide the new one), and must not leave the handler
             * with a part of the rules if one of them is invalid.
             */
            const vhosts: Pick<
              TSV,
              | "https"
              | "port"
              | "maintenance"
              | "defaultCondition"
              | "defaultProtection"
              | "locationCondition"
              | "locationCount"
              | "locationProtection"
              | "locationRegexp"
              | "headerList"
              | "forgeHeaders"
              | "vhostAlias"
            > = {
              https: {},
              port: {},
              maintenance: {},
              defaultCondition: {},
              defaultProtection: {},
              locationCondition: {},
              locationCount: {},
              locationProtection: {},
              locationRegexp: {},
              headerList: {},
              forgeHeaders: {},
              vhostAlias: {},
            };
            const safe: { [vhost: string]: SafeLib } = {};

            /**
             * Virtual host options initialization: the global value, in "_",
             * and the ones of the virtual hosts, set with or without it
             */
            (["https", "port", "maintenance"] as const).forEach((k) => {
              // @ts-ignore: conf[k] has the type of the option
              if (conf[k] !== undefined) vhosts[k]._ = conf[k];
              const name = `vhost${ucFirst(k)}`;
              Object.keys(conf.vhostOptions || {}).forEach((vhost: string) => {
                // @ts-ignore: val is a number
                const val: number = conf.vhostOptions[vhost]?.[name];
                // @ts-ignore: val has the type of the option
                if (val > 0) vhosts[k][vhost.toLowerCase()] = val;
              });
            });

            /**
             * Location rules initialization
             */

            Object.keys(conf.locationRules).forEach((vhost: string) => {
              // Configuration keys are matched case-insensitively too
              const name = vhost.toLowerCase();
              if (this.vhostList.indexOf(name) == -1) return;
              // Two keys may differ only by their case: keep the rules of both
              if (!vhosts.locationRegexp[name]) {
                vhosts.locationCount[name] = 0;
                vhosts.locationRegexp[name] = [];
                vhosts.locationProtection[name] = [];
                vhosts.locationCondition[name] = [];
                safe[name] = new SafeLib(conf);
              }

              // @ts-ignore conf.locationRules[vhost] exists
              const rules = conf.locationRules[vhost];
              Object.keys(rules).forEach((url) => {
                const [cond, prot] = this.conditionSub(rules[url], safe[name]);
                if (url === "default") {
                  vhosts.defaultCondition[name] = cond;
                  vhosts.defaultProtection[name] = prot;
                } else {
                  vhosts.locationCondition[name].push(cond);
                  vhosts.locationProtection[name].push(prot);
                  vhosts.locationRegexp[name].push(
                    // Rules are matched case-insensitively: a Node.js
                    // application often runs on a case-insensitive file
                    // system (macOS, Windows) or router, so "/ADMIN/SECRET"
                    // can serve the resource a "^/admin/secret" rule denies.
                    // A rule can opt out with "(?-i:...)", which RE2 honours
                    // inside a case-insensitive expression
                    new RE2(url.replace(/\(\?#.*?\)/g, ""), "i"),
                  );
                  vhosts.locationCount[name]++;
                }
              });
              if (!vhosts.defaultCondition[name]) {
                // istanbul ignore next
                vhosts.defaultCondition[name] = () => true;
                // istanbul ignore next
                vhosts.defaultProtection[name] = 0;
              }
            });

            /**
             * Headers initialization
             */

            if (conf.exportedHeaders !== undefined) {
              Object.keys(conf.exportedHeaders).forEach((vhost: string) => {
                const name = vhost.toLowerCase();
                // @ts-ignore
                const headers = <{ [k: string]: string }>(
                  // @ts-ignore: conf.exportedHeaders[vhost] is defined
                  conf.exportedHeaders[vhost]
                );
                if (this.vhostList.indexOf(name) == -1) return;
                // Headers may be set for a virtual host without any rule
                if (!safe[name]) safe[name] = new SafeLib(conf);
                if (!vhosts.headerList[name]) vhosts.headerList[name] = [];
                let sub = "";
                Object.keys(headers).forEach((header: string) => {
                  vhosts.headerList[name].push(header);
                  sub += `'${header}': ${this.substitute(headers[header])},`;
                });
                sub = sub.replace(/,$/, "");
                vm.runInContext(
                  `fg = function(session) {return {${sub}};}`,
                  safe[name],
                );
                // @ts-ignore: fg is now defined
                vhosts.forgeHeaders[name] = safe[name].fg;
              });
            }

            // TODO: post url initialization

            /**
             * Alias initialization
             */
            if (conf.vhostOptions !== undefined) {
              Object.keys(conf.vhostOptions).forEach((vhost: string) => {
                // @ts-ignore: conf.vhostOptions[vhost] is defined
                if (conf.vhostOptions[vhost].aliases) {
                  // @ts-ignore: conf.vhostOptions[vhost] is defined
                  conf.vhostOptions[vhost].aliases.forEach((alias: string) => {
                    vhosts.vhostAlias[alias.toLowerCase()] =
                      vhost.toLowerCase();
                  });
                }
              });
            }

            this.tsv.cookieDetect = new RE2(
              `\\b${this.tsv.cookieName}=([^;]+)`,
            );
            sessionAcc.ready.then(
              () => {
                // Requests use the previous sessions and rules until the new
                // ones are ready, and keep them if this fails
                this.sessionAcc = sessionAcc;
                Object.assign(this.tsv, vhosts);
                this.safe = safe;
                // The DevOps handler loads its virtual hosts again
                if (this.tsv.lastVhostUpdate) this.tsv.lastVhostUpdate = {};

                Logger(conf, true)
                  .then(async (logger) => {
                    this.userLogger = logger;
                    // Initialize message broker after logger is ready
                    const brokerInitialized = await this.msgBrokerInit(conf);
                    if (!brokerInitialized) {
                      this.userLogger.info(
                        "Handler initialized without message broker (real-time events disabled)",
                      );
                    }
                    // Start event loop for checking broker messages
                    this.startEventLoop();
                    resolve(true);
                  })
                  .catch((e) => {
                    // Logger initialization failed, throw error
                    // istanbul ignore next
                    throw new Error(`Logger error: ${e}`);
                  });
              },
              (e) => reject(`Unable to open the session storage: ${e}`),
            );
          })
          .catch((e: string) => {
            // istanbul ignore next
            reject(`Unable to get configuration: ${e}`);
          });
      });
    });
  }

  conditionSub(cond: string, ctx: SafeLib | undefined): [Function, number] {
    const OK = () => true;
    const NOK = () => false;
    if (cond === "accept") return [OK, 0];
    if (cond === "deny") return [NOK, 0];
    if (cond === "unprotect") return [OK, 1];
    if (cond === "skip") return [OK, 2];

    // TODO: manage app logout
    const res = condMatch.exec(cond);
    if (res && res[1]) {
      const url = res[1];
      if (url) {
        return [
          (session: LLNG_Session) => {
            session._logout = url;
            return false;
          },
          0,
        ];
      } else {
        return [
          (session: LLNG_Session) => {
            session._logout = this.tsv.portal();
            return false;
          },
          0,
        ];
      }
    }
    cond = this.substitute(cond);
    if (ctx) {
      sid++;
      vm.runInContext(
        `sub${sid.toString()} = function(req,session) {return (${cond});}`,
        ctx,
      );
      // @ts-ignore: cts is also a context
      return [ctx[`sub${sid.toString()}`], 0];
    } else {
      // istanbul ignore next
      throw new Error("Disabling safeJail is not supported");
    }
  }

  substitute(expr: string) {
    return (
      expr

        // Special macros
        .replace(/\$date\b/g, "this.date()")
        .replace(/\$vhost\b/g, "this.hostname(req)")
        .replace(/\$ip\b/g, "this.remote_ip(req)")

        // Session attributes: $xx is replaced by session.xx
        .replace(/\$(_*[a-zA-Z]\w*)/g, "session.$1")
    );
  }

  /**
   * Abstract method to be implemented by subclasses
   * Clears local session cache
   */
  abstract localUnlog(sessionId?: string): Promise<void>;

  /**
   * Parse Perl-style message broker module name
   * Handles formats:
   * - "::Redis" -> "redis"
   * - "Lemonldap::NG::Common::MessageBroker::Redis" -> "redis"
   * - "Redis" -> "redis"
   * - "redis" -> "redis"
   */
  private parseBrokerType(brokerType: string): string {
    if (!brokerType) return "nobroker";

    // Extract the last part after ::
    const match = brokerType.match(/::(\w+)$/);
    if (match) {
      return match[1].toLowerCase();
    }

    // Already a simple name
    return brokerType.toLowerCase();
  }

  /**
   * Initialize message broker from configuration
   * @param conf - LemonLDAP::NG configuration
   * @returns true if broker was successfully initialized, false if using fallback/none
   */
  protected async msgBrokerInit(conf: LLNG_Conf): Promise<boolean> {
    // Get message broker configuration
    // Parse Perl-style module name (::Redis, Lemonldap::NG::Common::MessageBroker::Redis)
    const brokerType = this.parseBrokerType(conf.messageBroker || "nobroker");
    const brokerOptions: MessageBrokerOptions = conf.messageBrokerOptions || {};

    // Set queue names from config
    this.tsv.eventQueueName =
      brokerOptions.eventQueueName || DEFAULT_EVENT_QUEUE;
    this.tsv.statusQueueName =
      brokerOptions.statusQueueName || DEFAULT_STATUS_QUEUE;
    this.tsv.checkTime = brokerOptions.checkTime || DEFAULT_CHECK_TIME;

    // Dynamic import of message broker module
    const moduleName = `@lemonldap-ng/message-broker-${brokerType.toLowerCase()}`;
    try {
      const BrokerModule = await import(moduleName);
      const BrokerClass = BrokerModule.default;

      // Create reader and writer instances
      this.tsv.msgBrokerReader = new BrokerClass(
        brokerOptions,
        this.userLogger,
      );
      this.tsv.msgBrokerWriter = new BrokerClass(
        brokerOptions,
        this.userLogger,
      );

      // Subscribe to event queue
      if (this.tsv.msgBrokerReader) {
        await this.tsv.msgBrokerReader.subscribe(this.tsv.eventQueueName);
        this.userLogger.debug(
          `Message broker ${brokerType} initialized, subscribed to ${this.tsv.eventQueueName}`,
        );
        return true;
      }
      return false;
    } catch (e) {
      this.userLogger.warn(
        `Failed to load message broker ${moduleName}: ${e}. Using NoBroker fallback.`,
      );
      // Fallback to NoBroker
      try {
        const NoBroker = (await import("@lemonldap-ng/message-broker-nobroker"))
          .default;
        this.tsv.msgBrokerReader = new NoBroker({}, this.userLogger);
        this.tsv.msgBrokerWriter = new NoBroker({}, this.userLogger);
        return false; // Using fallback, not the configured broker
      } catch {
        // No broker available at all
        this.userLogger.debug("No message broker available");
        return false;
      }
    }
  }

  /**
   * Start the event loop to check for broker messages
   * Uses setInterval for non-blocking periodic checks
   */
  protected startEventLoop(): void {
    if (this.eventLoopInterval) {
      // Already running
      return;
    }

    // Check interval (convert seconds to ms, minimum 1 second)
    const intervalMs = Math.max(
      MIN_CHECK_INTERVAL_MS,
      (this.tsv.checkTime || DEFAULT_CHECK_TIME) * 1000,
    );

    this.eventLoopInterval = setInterval(async () => {
      try {
        await this.checkEvents();
      } catch (e) {
        this.userLogger.error(`Event loop error: ${e}`);
      }
    }, intervalMs);

    this.userLogger.debug(`Event loop started with ${intervalMs}ms interval`);
  }

  /**
   * Stop the event loop and close all connections
   * Called to cleanly shutdown the handler (useful for tests)
   */
  public async stopEventLoop(): Promise<void> {
    if (this.eventLoopInterval) {
      clearInterval(this.eventLoopInterval);
      this.eventLoopInterval = null;
      this.userLogger.debug("Event loop stopped");
    }
    // Close session storage to stop background processes
    if (this.sessionAcc && typeof this.sessionAcc.close === "function") {
      await this.sessionAcc.close();
      this.userLogger.debug("Session storage closed");
    }
  }

  /**
   * Check for pending events from the message broker
   * Called periodically by the event loop
   */
  protected async checkEvents(): Promise<void> {
    if (!this.tsv.msgBrokerReader) {
      return;
    }

    try {
      const msg = await this.tsv.msgBrokerReader.getNextMessage(
        this.tsv.eventQueueName,
        0, // Non-blocking
      );

      if (msg) {
        this.tsv.checkMsg++;
        await processMessage(this, msg);
      }
    } catch (e) {
      this.userLogger.error(`Error checking events: ${e}`);
    }
  }

  /**
   * Publish an event to the message broker
   * @param action - Action type
   * @param data - Additional data to include
   */
  protected async publishEvent(
    action: string,
    data: Record<string, any> = {},
  ): Promise<void> {
    if (!this.tsv.msgBrokerWriter) {
      return;
    }

    const msg: BrokerMessage = {
      action,
      channel: this.tsv.eventQueueName,
      ...data,
    };

    try {
      await this.tsv.msgBrokerWriter.publish(this.tsv.eventQueueName, msg);
      this.userLogger.debug(`Published event: ${action}`);
    } catch (e) {
      this.userLogger.error(`Failed to publish event ${action}: ${e}`);
    }
  }

  /**
   * Returns the portal URL from configuration
   * @returns Portal URL string
   */
  portal(): string {
    return this.tsv.portal();
  }
}

export default HandlerInit;
