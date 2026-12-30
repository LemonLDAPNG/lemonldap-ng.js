import { LLNG_Session } from "@lemonldap-ng/types";
import HandlerInit from "./init";
import { canonicalUri, InvalidUriError, rawRequestUri } from "./canonicalUri";
import express from "express";
import http from "http";
import type RE2 from "re2";

/**
 * Default internal cache timeout in seconds
 */
const DEFAULT_INTERNAL_CACHE_TIMEOUT = 15;

/**
 * A Host header is a hostname (or an IP address) with an optional port. Any
 * other value is refused: a Host header containing a path or a query would
 * end up in the URLs built for redirections. Underscores are accepted because
 * Docker Compose and some internal DNS use them.
 */
const VALID_HOST =
  /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?(?:\.[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?)*\.?)(?::[0-9]{1,5})?$/;

function isValidHost(host: string): boolean {
  return VALID_HOST.test(host);
}

/**
 * A malformed request must not be redirected to the portal: answer with a
 * plain 400.
 */
function sendBadRequest(res: http.ServerResponse) {
  res.writeHead(400, "Bad request");
  res.end();
}

/**
 * Location rules are matched against the canonical URI. Rules can contain GET
 * parameters, so the whole URI is tested first, but the path alone is tested
 * too: an anchored rule such as "^/admin$" must still apply to "/admin?x=1",
 * as it did when only the pathname was compared.
 */
function ruleMatches(regex: RE2, uri: string): boolean {
  if (regex.test(uri)) return true;
  const questionMark = uri.indexOf("?");
  return questionMark > 0 && regex.test(uri.slice(0, questionMark));
}

/**
 * Escape a user-controlled value before writing it in a log line: a decoded
 * URI can contain CR/LF and forge fake log entries.
 */
function logValue(value: string): string {
  return JSON.stringify(value);
}

export type FastCGI_Opts = {
  mode: string | undefined;
  port: number | undefined;
  ip: string | undefined;
};

class LemonldapNGHandler extends HandlerInit {
  /* Internal handler cache for session data */
  protected lastSessionId: string | null = null;
  private lastSessionData: LLNG_Session | null = null;
  private lastSessionTime: number = 0;

  init() {
    return this.reload();
  }

  /**
   * run(), the access control function
   */
  run(
    req: express.Request | http.IncomingMessage,
    res: http.ServerResponse,
    next: Function,
  ) {
    /* 1 - get data */
    const host = req.headers.host;
    if (host === undefined || !isValidHost(host)) {
      this.userLogger.error("Missing or invalid Host header");
      sendBadRequest(res);
      return;
    }
    const vhost = this.resolveAlias(req);
    const rawUri = rawRequestUri(req.url);

    let uri: string;
    try {
      uri = canonicalUri(req.url);
    } catch (e) {
      if (e instanceof InvalidUriError) {
        this.userLogger.warn(`Refusing malformed URI ${logValue(e.uri)}`);
      } else {
        // istanbul ignore next
        this.userLogger.error(
          `Unable to canonicalize URI: ${logValue(String(e))}`,
        );
      }
      sendBadRequest(res);
      return;
    }

    /* 2 - check for maintenance mode */
    if (this.tsv.maintenance[vhost] ?? this.tsv.maintenance._)
      return this.setError(res, "/", 503, "Service Temporarily Unavailable");

    /* 3 - check if current URI is protected */
    const protection = this.isUnprotected(req, uri);
    if (protection === 2) {
      // SKIP: Clear internal session data
      this.lastSessionId = null;
      this.lastSessionData = null;
      this.lastSessionTime = 0;
      this.cleanHeaders(req);
      this.hideCookie(req);
      return next();
    }

    /* 4 - search for LLNG cookie (or any other credential, see subclasses) */
    Promise.resolve(this.fetchId(req))
      .then((id) => {
        if (id === "") {
          return this.goToPortal(res, this.selfUri(vhost, rawUri, host));
        }
        this.retrieveSession(id, req)
          .then((session) => {
            const user = session[this.tsv.whatToTrace];
            this.userLogger.debug(`User ${user} identified`);
            this.grant(req, uri, session)
              .then((grantResult) => {
                if (grantResult) {
                  this.sendHeaders(req, session);
                  this.hideCookie(req);
                  next();
                  this.userLogger.info(
                    `${logValue(vhost)}: user ${user} was granted access to ${logValue(uri)}`,
                  );
                } else {
                  this.forbidden(req, res, session);
                  this.userLogger.notice(
                    `${logValue(vhost)}: user ${user} was denied access to ${logValue(uri)}`,
                  );
                }
              })
              .catch((e) => {
                this.userLogger.error(`Authorization check failed: ${e}`);
                this.setError(res, "/", 503, "Service Unavailable");
              });
          })

          .catch((_e) => {
            /* Expired session */
            this.goToPortal(res, this.selfUri(vhost, rawUri, host));
          });
      })
      // istanbul ignore next
      .catch((e) => {
        this.userLogger.error(`Unable to fetch session id: ${e}`);
        this.goToPortal(res, this.selfUri(vhost, rawUri, host));
      });
  }

  selfUri(vhost: string, uri: string, host: string = vhost) {
    return (
      (this.tsv.https && this.tsv.https[vhost] ? "https" : "http") +
      "://" +
      host +
      uri
    );
  }

  nginxServer(fcgiOpt: FastCGI_Opts) {
    fcgiOpt.mode || (fcgiOpt.mode = "fcgi");
    fcgiOpt.port || (fcgiOpt.port = 9090);
    fcgiOpt.ip || (fcgiOpt.ip = "localhost");

    const srv: typeof http =
      fcgiOpt.mode === "fcgi" ? require("node-fastcgi") : http;
    srv
      .createServer((req, res) => {
        const next = () => {
          res.writeHead(200, req.headers);
        };
        this.run(req, res, next);
      })
      .listen(fcgiOpt.port, fcgiOpt.ip);
  }

  setError(res: http.ServerResponse, uri: string, code: number, txt: string) {
    if (this.tsv.useRedirectOnError) {
      const url = this.tsv.portal() + `?lmError=${code.toString()}&url=`;
      //+ (new Buffer.from(encodeURI(uri))).toString('base64');
      // @ts-ignore: res.redirect may exist
      if (res.redirect) {
        // @ts-ignore: res.redirect may exist
        res.redirect(url);
      } else {
        res.writeHead(401, { Location: url });
      }
    } else {
      // @ts-ignore: res.redirect may exist
      if (res.redirect) {
        // @ts-ignore: res.status may exist
        res.status(code).send(txt);
      } else {
        res.writeHead(code, txt);
      }
    }
  }

  isUnprotected(req: express.Request | http.IncomingMessage, uri: string) {
    const vhost = this.resolveAlias(req);
    if (!this.tsv.defaultCondition[vhost]) return false;
    for (let i = 0; i < this.tsv.locationRegexp[vhost].length; i++) {
      if (ruleMatches(this.tsv.locationRegexp[vhost][i], uri))
        return this.tsv.locationProtection[vhost][i];
    }
    return this.tsv.defaultProtection[vhost];
  }

  resolveAlias(req: express.Request | http.IncomingMessage) {
    // @ts-ignore: req.headers.host has already been validated
    const host: string | undefined = req.headers.host;
    if (!host) return "undef";
    // Host names are case-insensitive and may carry a port, IPv6 brackets and
    // a trailing dot: "TEST1.EXAMPLE.COM.:443" designates "test1.example.com"
    const vhost = host
      .replace(/:\d+$/, "")
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "")
      .toLowerCase();
    return this.tsv.vhostAlias[vhost] || vhost;
  }

  fetchId(
    req: express.Request | http.IncomingMessage,
  ): string | Promise<string> {
    if (req.headers.cookie) {
      const res = this.tsv.cookieDetect.exec(req.headers.cookie);
      if (res && res[1] != "0") return res[1];
    }
    return "";
  }

  retrieveSession(id: string, _req?: express.Request | http.IncomingMessage) {
    return new Promise<LLNG_Session>((resolve, reject) => {
      if (this.sessionAcc === undefined)
        // istanbul ignore next
        return reject("Server not ready, please wait");

      const now = (Date.now() / 1000) | 0;
      const internalCacheTimeout =
        this.tsv.handlerInternalCache || DEFAULT_INTERNAL_CACHE_TIMEOUT;

      // Check internal handler cache first (efficient for persistent connections)
      if (
        this.lastSessionId === id &&
        this.lastSessionData &&
        now - this.lastSessionTime < internalCacheTimeout
      ) {
        this.userLogger.debug(`Get session ${id} from internal cache`);
        return resolve(this.lastSessionData);
      }

      // Clear stale internal cache
      this.lastSessionId = null;
      this.lastSessionData = null;

      this.sessionAcc
        .get(id)
        .then((session: LLNG_Session) => {
          // The store may hold other kinds of sessions under the same kind of
          // id (OIDC offline sessions when oidcStorage is unset): only an SSO
          // session authenticates, as the Perl handler opens it with
          // kind => "SSO". A session that does not say its kind is accepted,
          // as there.
          const kind = (session as { _session_kind?: unknown })._session_kind;
          if (kind !== undefined && kind !== null && kind !== "SSO") {
            return reject(`Session ${id} is not an SSO session`);
          }
          // A missing or non numeric _utime would make the comparison below
          // false, and the session would never expire
          const utime = Number(session._utime);
          if (!session._utime || !Number.isFinite(utime)) {
            return reject(`Session ${id} has no valid _utime`);
          }
          if (
            now - utime > this.tsv.timeout ||
            (this.tsv.timeoutActivity &&
              session._lastSeen &&
              // @ts-ignore: session._lastSeen is defined
              now - session._lastSeen > this.tsv.timeoutActivity)
          ) {
            reject(`Session ${id} expired`);
          } else {
            if (
              this.tsv.timeoutActivity &&
              // @ts-ignore: session._lastSeen is defined
              now - session._lastSeen > 60
            ) {
              session._lastSeen = now;
              // @ts-ignore this.sessionAcc is defined here
              this.sessionAcc.update(session);
            }
            // Update internal cache
            this.lastSessionId = id;
            this.lastSessionData = session;
            this.lastSessionTime = now;

            resolve(session);
          }
        })
        .catch((e: string) => {
          reject(`Session ${id} can't be found in store: ${e}`);
        });
    });
  }

  /**
   * Local unlog - clear session from all local caches
   * @param sessionId - Optional session ID to clear (uses last cached if not provided)
   */
  async localUnlog(sessionId?: string): Promise<void> {
    this.userLogger.debug("Local handler logout");

    const id = sessionId || this.lastSessionId;

    // Clear internal handler cache
    this.lastSessionId = null;
    this.lastSessionData = null;
    this.lastSessionTime = 0;

    if (id && this.sessionAcc) {
      this.sessionAcc.clearMemoryCache(id);
      await this.sessionAcc.clearLocalCache(id);
    }
  }

  grant(
    req: express.Request | http.IncomingMessage,
    uri: string,
    session: LLNG_Session,
  ) {
    return new Promise<boolean>((resolve, reject) => {
      const vhost = this.resolveAlias(req);
      const unknown = `No configuration found for ${vhost} (or not listed in Node.js virtualHosts)`;
      if (
        !Object.prototype.hasOwnProperty.call(this.tsv.defaultCondition, vhost)
      ) {
        return reject(unknown);
      }
      const defaultCondition = this.tsv.defaultCondition[vhost];
      if (typeof defaultCondition !== "function") {
        return reject(unknown);
      }
      if (this.tsv.locationRegexp[vhost]) {
        for (let i = 0; i < this.tsv.locationRegexp[vhost].length; i++) {
          const regex = this.tsv.locationRegexp[vhost][i];
          if (ruleMatches(regex, uri)) {
            return resolve(this.tsv.locationCondition[vhost][i](req, session));
          }
        }
      }
      // A refusal is not an error: like a location rule, resolve(false) lets
      // run() answer 403 instead of 503
      resolve(!!defaultCondition(req, session));
    });
  }

  /**
   * Remove from the request the headers that only the handler may set, whatever
   * their case and with "_" for "-", as the Perl handler does
   */
  cleanHeaders(req: express.Request | http.IncomingMessage) {
    const normalize = (name: string) => name.toLowerCase().replace(/_/g, "-");
    const reserved = new Set(
      ["Lm-Remote-User"]
        .concat(this.tsv.headerList[this.resolveAlias(req)] || [])
        .map(normalize),
    );
    const isReserved = (name: string) =>
      reserved.has(normalize(name)) || /^header(?:name|value)\d+$/i.test(name);

    Object.getOwnPropertyNames(req.headers)
      .filter(isReserved)
      .forEach((name) => delete req.headers[name]);
    // Computed by Node.js on first access, from the initial length of
    // rawHeaders: to be read before removing anything there
    const distinct = req.headersDistinct || {};
    Object.keys(distinct)
      .filter(isReserved)
      .forEach((name) => delete distinct[name]);
    // rawHeaders is a flat list: name, value, name, value...
    const raw = req.rawHeaders || [];
    for (let i = raw.length - 2; i >= 0; i -= 2) {
      if (isReserved(raw[i])) raw.splice(i, 2);
    }
  }

  sendHeaders(
    req: express.Request | http.IncomingMessage,
    session: LLNG_Session,
  ) {
    const vhost = this.resolveAlias(req);
    // Before anything that may fail: without a value to export, the
    // application must not see the one of the client
    this.cleanHeaders(req);
    try {
      let i = 0;
      // @ts-ignore
      req.headers["Lm-Remote-User"] = session[this.tsv.whatToTrace];
      const map = this.tsv.forgeHeaders[vhost](session);
      Object.keys(map).forEach((k: string) => {
        i++;
        req.headers[k] = map[k];
        // Node.js applications read headers in lower case, as req.get() does.
        // Not enumerable, so that copying the headers (proxy, FastCGI answer)
        // does not send them twice
        const lower = k.toLowerCase();
        if (lower !== k) {
          Object.defineProperty(req.headers, lower, {
            value: map[k],
            configurable: true,
            enumerable: false,
            writable: true,
          });
        }
        if (req.headersDistinct && map[k] !== undefined) {
          req.headersDistinct[lower] = [map[k]];
        }
        req.rawHeaders.push(k, map[k]);

        // req.redirect is defined when running under express. If not
        // we are running as FastCGI server
        // @ts-ignore
        if (!req.redirect) {
          req.headers[`Headername${i}`] = k;
          req.headers[`Headervalue${i}`] = map[k];
        }
      });
    } catch (e) {
      this.userLogger.error(`Headers maybe not sent: ${e}`);
      // istanbul ignore next
      return;
    }
  }

  hideCookie(req: express.Request | http.IncomingMessage) {
    if (req.headers.cookie)
      req.headers.cookie = req.headers.cookie.replace(
        this.tsv.cookieDetect,
        "",
      );
  }

  forbidden(
    req: express.Request | http.IncomingMessage,
    res: http.ServerResponse,
    session: LLNG_Session,
  ) {
    // Clear local cache on forbidden (fire and forget, but catch errors)
    this.localUnlog(session._session_id).catch((e) => {
      this.userLogger.error(`Failed to clear local cache: ${e}`);
    });

    if (session._logout) {
      this.goToPortal(res, session._logout, "logout=1");
    } else {
      this.setError(res, "/", 403, "Forbidden");
    }
  }

  goToPortal(res: http.ServerResponse, uri: string, args: string = "") {
    if (typeof this.tsv.portal !== "function") {
      this.setError(res, uri, 503, "Waiting for configuration");
      // istanbul ignore next
      return;
    }
    const urlc =
      this.tsv.portal() +
      (uri
        ? // As the Perl handler does, the URL is base64-encoded and then
          // percent-escaped (+ / = in the base64 alphabet); encoding the URL
          // itself would alter the resource the user is sent back to
          "?url=" + encodeURIComponent(Buffer.from(uri).toString("base64"))
        : "") +
      (args ? (uri ? "&" : "?") + args : "");

    // req.redirect is defined when running under express. If not
    // we are running as FastCGI server
    // @ts-ignore
    if (res.redirect) {
      // @ts-ignore
      res.redirect(urlc);
    } else {
      // Nginx doesn't accept 302 from a auth request. LLNG Nginx configuration
      // maps 401 to 302 when "Location" is set
      res.writeHead(401, { Location: urlc });
    }
  }
}

export default LemonldapNGHandler;
