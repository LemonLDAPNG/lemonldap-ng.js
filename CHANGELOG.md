# Changelog

## 0.10.1

- handler: **security** — location rules are matched against a canonical request
  URI, ported from `Lemonldap::NG::Handler::Main::canonicalUri()`: the path is
  percent-decoded (including `%2f`) and duplicate slashes are removed, and the
  query string is kept for rules that contain GET parameters. The previous
  normalization did not decode `%2f`, so a deny rule such as `^/admin/secret`
  was bypassed by `/admin%2fsecret` (matched by a permissive `^/admin` rule
  instead). This completes the CVE-2020-24660 fix
- handler: **security** — the path is decoded until it is stable, since a
  Node.js application or its framework may decode it more than once: `%252f`,
  `%25252f`, ... are seen as `/`
- handler: **security** — a raw or decoded `.` or `..` segment is now refused
  with a 400 instead of being removed. Node.js routers do not normalize dot
  segments: Express routes `/admin/..%2Fpublic` and `/admin/../public` under
  `/admin` while a normalized path would be `/public`, so a deny rule could be
  bypassed by a skip rule on `/public`. A front web server that normalizes dot
  segments itself is not affected, since the handler then receives the
  normalized path
- handler: **security** — rules are matched case-insensitively, since an
  application may run on a case-insensitive file system (macOS, Windows) or
  router: `^/admin/secret` now matches `/ADMIN/SECRET`. A rule can opt out with
  `(?-i:...)`, which RE2 honours inside a case-insensitive expression
- handler: **security** — a rule is tried against the canonical path and query,
  then against the path alone: `^/admin$` still applies to `/admin?x=1`, as it
  did before the query string was kept, while a rule containing GET parameters
  keeps working. A `?` decoded from `%3f` in the path stays encoded: it belongs
  to the path, not to the query string, so `^/public$` is not applied to
  `/public%3Fx`
- handler: **security** — the Host header is validated (hostname or IP address
  with an optional port; underscores are accepted for Docker Compose service
  names) and a malformed one is refused with a 400, since it ended up in the
  URLs built for redirections. The virtual host is then resolved from it (port,
  IPv6 brackets and trailing dot removed, case folded, aliases applied), and
  the maintenance mode and the HTTPS setting use that value instead of the raw
  one
- handler: virtual host configuration keys (`nodeVhosts`, `locationRules`,
  `exportedHeaders`, `vhostOptions` and their aliases) are now matched
  case-insensitively, like the Host header, so a configuration written with
  `App.example.com` keeps working instead of being ignored
- handler: the client is redirected with the URI it actually requested, its
  percent-encoded path included, and the `url` parameter sent to the portal is
  the base64 of that URL, percent-escaped (`+`, `/`, `=`) as the Perl handler
  does, instead of a percent-encoded URL encoded a second time
- handler: the URI is escaped before being written in logs, so that a decoded
  CR/LF can not forge log entries
- safelib: `hostname()` returns the Host header without port, IPv6 brackets and
  trailing dot, in lower case, like the handler does to resolve the virtual
  host
- handler: the `normalize-url` dependency is dropped
- handler: the obsolete Jest tests (`express.test.js`) are replaced by Vitest
  tests: `canonicalUri.test.ts` and `handlerMain.test.ts`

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
