# Changelog

## Unreleased

- conf-rest, session-rest: use the `fetch` built into Node.js (18 or later)
  instead of `node-fetch`, which pulled the deprecated `node-domexception`. It
  refuses the ports blocked by the Fetch standard, 6000 or 10080 for example
  ([#78](https://github.com/LemonLDAPNG/lemonldap-ng.js/issues/78))

## 0.10.5

- handler: **security** — the exported headers (`Auth-User`...) sent by the
  client are removed, whatever their case, also on a `skip` location: an
  application reading them in lower case or with `req.get()` got the value of
  the client. They can now be read with any case. An exported `Authorization`
  or `Cookie` is therefore removed on `skip` locations too, as in Perl
  (GHSA-gvxv-x6jj-p926)
- handler: **security** — a configuration reload replaces the previous location
  rules, headers, aliases and maintenance mode instead of adding to them: a rule
  that became stricter was ignored until the next restart (GHSA-8456-3xrm-p643)
- handler: `vhostMaintenance`, `vhostHttps` and `vhostPort` are honoured without
  the global option, as in Perl. **Check them before upgrading**: they were
  ignored in that case
- handler: headers set for a virtual host without any rule no longer make the
  whole initialization fail
- handler: a session storage that cannot be opened makes the initialization or
  the reload fail, instead of an unhandled rejection
- handler: during a reload, or when it fails, the previous session storage and
  rules are used: users were redirected to the portal

## 0.10.4

- conf-mongodb: update mongodb dependency to 7.8.0 (GHSA-qmhq-mh7j-xr7c)

## 0.10.3

- handler: **security** — only an SSO session authenticates: a session the
  store holds under the cookie value with another `_session_kind` (an OIDC
  session when `oidcStorage` is unset) is refused, as in the Perl handler; a
  session without a numeric `_utime` is treated as expired

## 0.10.2

- handler: a user refused by the `default` location rule is answered 403
  instead of 503 (the refusal was rejected as an error, see
  [ldap-rest#855](https://github.com/linagora/ldap-rest/issues/855))

## 0.10.1

- handler: **security** — rules are matched against a canonical request URI
  (port of `Lemonldap::NG::Handler::Main::canonicalUri()`): decoded until stable
  (`%2f`, `%252f`), duplicate slashes removed, query string kept. This completes
  the CVE-2020-24660 fix (see
  [GHSA-74vj-gq94-gp9r](https://github.com/LemonLDAPNG/lemonldap-ng.js/security/advisories/GHSA-74vj-gq94-gp9r))
- handler: **security** — a raw or decoded `.`/`..` segment is refused (400) and
  rules are matched case-insensitively (`(?-i:...)` opts out): Node.js routers
  do not normalize dot segments and may ignore case
- handler: **security** — a rule is tried on path and query, then on the path
  alone (`^/admin$` applies to `/admin?x=1`); a decoded `%3f` stays encoded
- handler: **security** — the `Host` header is validated (400) and normalized
  (port, IPv6 brackets, trailing dot, case) to resolve the virtual host,
  maintenance mode and HTTPS; configuration keys are normalized the same way
- handler: redirections use the requested URI, and the portal `url` parameter is
  its base64; the URI is escaped in logs
- safelib: `hostname()` normalizes the Host header like the handler
- handler: `normalize-url` is dropped, the obsolete Jest tests are replaced by
  Vitest tests

## 0.10.0

- All packages: ship `.d.mts` declarations and declare per-condition
  `types` in the `exports` map, so that TypeScript resolves the types of
  ESM imports under `node16`, `nodenext` and `bundler` module resolution
  instead of failing with TS7016 (#64)
- All packages: bump to 0.10.0, internal dependencies now require `^0.10.0`
- handler: complete the OAuth2 handler port
  (`Lemonldap::NG::Handler::Lib::OAuth2`). A Bearer token now designates an
  access token session, which is followed to the user (or offline) session it
  was issued for, instead of being used directly as a user session id. Token
  attributes (`_scope`, `_clientId`, `_clientConfKey`, `_oidc_grant_type`,
  `_audiences`, `_accessToken`) are exposed to rules and headers,
  unauthenticated requests get a `401` with a `WWW-Authenticate: Bearer`
  challenge (RFC 6750) instead of a redirection to the portal, the
  `Authorization` header is hidden from the protected application, and
  `unlog`/`delSession` also purge the OIDC session caches so that a revoked
  token stops being honoured at once. `oidcStorage`, `oidcStorageOptions` and
  `oidcRPMetaDataOptions` are read from the configuration and applied again on
  every reload
- handler: **breaking** — a user session id is no longer accepted as a Bearer
  token, and a session id not shaped like one (`/^[A-Za-z0-9_-]+$/`) is refused
  before reaching the storage. Deployments using a custom session id generator
  producing other characters must adapt it
- handler: `fetchId()` may now return a promise, and `retrieveSession()`
  receives the request as an optional second argument
- jwt: `getAccessTokenSessionId()` only returns a `jti` claim that is a
  non-empty string, as its signature promises

## 0.9.6

- Update re2 to 1.26.1

## 0.9.5

- Fix npm audit vulnerabilities and update dependencies
- conf-yaml: upgrade js-yaml from 4.x to 5.x
- session-sqlite: upgrade sqlite3 from 5.x to 6.x. Its prebuilt binaries are
  linked against GLIBC 2.38: on older systems (Debian 12, Ubuntu 22.04), install
  with `npm_config_build_from_source=sqlite3`
- conf, conf-ldap, conf-rdbi, handler: keep the original error as `cause` when
  rethrowing
- safelib: drop dead code in `timeRange()` (no behaviour change)
- Replace the unmaintained rollup-plugin-cleaner by a local plugin (build only)

Published packages: `@lemonldap-ng/conf`, `@lemonldap-ng/conf-ldap`,
`@lemonldap-ng/conf-rdbi`, `@lemonldap-ng/conf-yaml`, `@lemonldap-ng/safelib`,
`@lemonldap-ng/session-sqlite`, `lemonldap-ng-handler`.

## 0.9.4

- Migrate test framework from Jest to Vitest
- Fix npm audit vulnerabilities and update dependencies
  (qs, serialize-javascript, brace-expansion, vite, tar, …)

## 0.9.3

- Fix npm audit vulnerabilities (tar, lodash overrides)

## 0.7.0

- Update dependencies

## 0.6.2

- Add missing types fields

## 0.6.1

- More tests
- Fix error codes

## 0.6.0

- Rewrite to Typescript and then find and fix a lot of bugs
- Fix SQL support for Node.js >= 14
- BREACKING CHANGES:
  - SQL stack changed: [perl-dbi](./packages/perl-dbi/README.md) is now based
    on [Knex](https://www.npmjs.com/package/knex). If you are using a SQL
    database, you have to install the related module:
    - PostgreSQL: [pg](https://www.npmjs.com/package/pg)
    - MySQL: [mysql](https://www.npmjs.com/package/mysql)
    - Oracle: [oracledb](https://www.npmjs.com/package/oracledb)

## 0.5.5

- LDAP: custom CA support
- Build deps: add missing iconv, ipaddr.js, random-bytes
- Fix URL normalizaion

Thanks to Samuel Martin Moro to have fixed this points

## 0.5.4

- Switch to lerna

## 0.5.2

- Better URL normalization (see CVE-2020-24660)

## 0.5.1

- Don't fail if configuration is not ready but return 503 (#4)

## 0.5.0

- BREAKING CHANGE:
  - Cryptographic functions are now compatible with LLNG ≥ 2.0.5 but then
    may be incompatible with previous versions.

## 0.4.0

- Reorganize and rename main package to "lemonldap-ng-handler"

## 0.3.0 - 2018-07-01

- Add UWSGI logger
- Fix "skip" management (#1)

## 0.2.9 - 2018-06-07

- Bug: bad host header in DevOps rules.json query
- Add DevOpsST handler

## 0.2.8 - 2018-05-29

- Bug: bad conf order in fileConf when cfgNum>9
- Change bug database to OW2 GitLab
- Add YAMLFile configuration backend
- Add LDAP configuration backend
- Add LDAP session backend

## 0.2.7 - 2018-05-24

- Add MongoDB configuration backend

## 0.2.6 - 2018-05-21

- Propagate vm in DevOps handler

## 0.2.5 - 2018-05-21

- Fix bug in rules compilation
- Replace `eval` calls by execution in Node.js vm

## 0.2.4 - 2018-05-20

- Fix bug when old session exists (fileSession)
- Add missing header Lm-Remote-User

## 0.2.3 - 2018-05-17

- Fix bug in DevOps handler when RULES_URL is used
- Fix bug in REST configuration backend
- replace is-in-subnet dependency by ipaddr.js (more easy to build and
  available in Debian)
- Add REST sessions backend

## 0.2.2 - 2018-05-13

- Use mocha for test
- Evaluate Perl hash in lemonldap-ng.ini file
- Add Redis session backend
- Add all [extended function](https://lemonldap-ng.org/documentation/2.0/extendedfunctions)

## 0.2.1 - 2018-05-09

- Add logger system (Std and Syslog)
- Fix inheritance error in DevOps handler

## 0.2.0 - 2018-05-03

- Move nodedbi to optionalDependencies
- Use SPDX license name

## 0.1.9 - 2018-05-02

- Add Apache::Session::Browseable::{PgHstore,PgJSON} support
- Add REST conf backend
- Switch to nodedbi (instead of node-dbi) for DB access

## 0.1.8 - 2018-04-23

- Fix "Unable to give options to nginxServer"
- Add RDBI support

## 0.1.7 - 2018-04-22

- Missing compilation for ServiceToken

## 0.1.6 - 2018-04-22

- Crypto lib
- Handlers:
  - ServiceToken
  - DevOps

## 0.1.5 - 2018-04-16

- Update doc links

## 0.1.4 - 2018-04-16

- Add Nginx authorization server support
