# @lemonldap-ng/conf-mongodb

@lemonldap-ng/conf-mongodb is the database connector for MongoDB configuration storage.

@lemonldap-ng/conf-mongodb is a component of [lemonldap-ng-handler](https://www.npmjs.com/package/lemonldap-ng-handler),
a Node.js handler for [LemonLDAP::NG WebSSO](https://lemonldap-ng.org).

## Configuration

In the `[configuration]` section of `lemonldap-ng.ini`, with `type = MongoDB`:

- `dbName` (default `llConfDB`) and `collectionName` (default `configuration`)
  hold the configurations.
- `host` (default `localhost`) and `port` (default `27017`). As with the Perl
  backend, `host` may be a list of hosts (`a:27017,b`) or a whole
  `mongodb://` connection string.
- The other options of the Perl backend, in snake_case or camelCase, go to
  the driver: `username`, `password`, `db_name` (the database to authenticate
  against), `auth_mechanism`, `auth_mechanism_properties` (`KEY:value,...` or
  JSON), `connect_timeout_ms`, `heartbeat_frequency_ms`, `j`,
  `local_threshold_ms`, `max_time_ms` (applied to each query),
  `read_pref_mode`, `read_pref_tag_sets` (JSON), `replica_set_name`,
  `server_selection_timeout_ms`, `socket_timeout_ms`, `ssl`, `w`, `wtimeout`
  and `read_concern_level`. `bson_codec`, `server_selection_try_once` and
  `socket_check_interval_ms` have no equivalent in the Node.js driver and are
  ignored.

An empty value is unset; a value that cannot be read (`port = abc`) stops the
backend from starting.
