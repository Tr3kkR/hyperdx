# HyperDX with SQLite metadata (a fork)

This repository is a fork of
[HyperDX](https://github.com/ClickHouse/ClickStack), the open source
observability platform built on ClickHouse. Upstream is now developed by
ClickHouse, Inc. as **ClickStack**, and was previously `hyperdxio/hyperdx`.

The fork makes one change: **HyperDX's application metadata is stored in a local
SQLite 3 database instead of MongoDB.** Everything else is upstream's work.

> **Not an official HyperDX or ClickStack distribution.** Please don't report
> problems with this fork to the upstream project, which doesn't support it.
> Report them on this repository's issue tracker instead.

## Whose work is this?

Almost all of the code here was written by the HyperDX/ClickStack authors and
contributors: the UI, the query engine, search, dashboards, alerting, the MCP
server, the CLI, the OpenTelemetry collector build, and everything else.
Upstream has around 2,500 commits. This fork carries about ten on top, and they
touch roughly 290 of the repository's ~2,300 files.

My part, by Nathan Dornbrook, is the storage layer for application metadata and
the work needed to make the rest of the codebase use it:

- An embedded SQLite store with versioned migrations
  (`packages/api/migrations/sqlite/`) and a repository module per table
  (`packages/api/src/db/`). It uses Node's built-in `node:sqlite` driver in WAL
  mode.
- Moving every Mongoose model to SQLite in stages: teams, users and sessions;
  invites and preferences; connections and sources; dashboards, saved searches
  and webhooks; alerts and alert history.
- Removing the MongoDB runtime, test stack and container images, and porting the
  test suite to SQLite fixtures.
- Porting upstream features that were built on MongoDB onto the SQLite store
  when the fork is rebased, for example team-owned API keys and alert-history
  group values.
- Bundling fonts so the app builds on networks that can't reach Google Fonts.

If something works well in this fork, it most likely comes from upstream. If
something about metadata storage is broken, it's most likely mine.

## Why a SQLite fork?

Upstream HyperDX keeps telemetry (logs, traces, metrics, session replays) in
ClickHouse, and keeps application metadata (users, sessions, teams, saved
searches, dashboards, alerts, webhooks, connection settings) in MongoDB. That
works well for many deployments. In some places, MongoDB is a problem:

- **Licensing policy.** MongoDB's server has been licensed under the SSPL
  since 2018. The Open Source Initiative doesn't recognize the SSPL as an open
  source license, and some organizations don't allow it.
- **Hardware.** MongoDB 5.0 and later need a CPU with AVX on x86-64, which rules
  out some older servers, small VMs and emulated environments.
- **Operational weight.** A second stateful server has to be run, patched,
  secured, monitored and backed up, even when it holds only a few megabytes of
  configuration.
- **Restricted networks.** Air-gapped and locked-down environments make every
  extra image and dependency harder to get approved and kept up to date.

SQLite avoids all of these. It's public domain, runs inside the API process, and
needs no server. All of the metadata lives in one file that you back up with
`sqlite3 hyperdx.db ".backup backup.db"`.

The trade-off: SQLite allows one writer at a time, and the file must be on local
disk. The API, the alert task and the dashboard provisioner must share that
disk. This fork targets single-host deployments. It is not designed for running
many API replicas across machines; use upstream for that.

This fork starts from an empty database. There is no tool that migrates an
existing MongoDB deployment's data into SQLite.

## Why not keep the metadata in ClickHouse?

ClickHouse is already running, so it's tempting to store the metadata there too.
That's the wrong tool for the job, and the reasons apply to OLAP systems in
general, not just ClickHouse. If you are designing a system like this, the
distinction is worth understanding.

**OLAP and OLTP databases optimize for opposite workloads.** An analytical
(OLAP) database such as ClickHouse, Druid, Pinot, BigQuery or Snowflake is built
to scan billions of rows across a few columns and aggregate them, while taking
in data in large append-only batches. A transactional (OLTP) database such as
SQLite, PostgreSQL or MySQL is built for many small reads and writes of
individual rows, each of which has to be correct the moment it commits.
Application metadata is a textbook OLTP workload: thousands of rows, read and
updated one at a time, where every write must be correct.

Concretely, metadata needs things that OLAP engines don't provide, or provide
only partially:

1. **Transactions across rows.** Removing a team member means checking they
   aren't the last person on the team, reassigning their alerts and deleting
   their account, all at once or not at all. ClickHouse's multi-statement
   transactions are experimental. Without them, a crash or a concurrent request
   can leave the data half-changed. In this fork, that whole operation is a
   single SQLite transaction.

2. **Uniqueness constraints.** Two users must not share an email address, and
   two webhooks in a team must not share a name. In ClickHouse the table's
   primary key only orders the data on disk; it doesn't make rows unique, and
   nothing rejects a duplicate insert. Most cloud warehouses accept `UNIQUE` or
   `PRIMARY KEY` declarations but don't enforce them. Checking in application
   code first is a race: two concurrent requests can both see "no duplicate" and
   both insert.

3. **Cheap, immediately visible updates and deletes.** Renaming a dashboard is
   an in-place update in an OLTP database. ClickHouse stores data in immutable
   parts. A classic `ALTER TABLE ... UPDATE` is a "mutation" that rewrites whole
   parts in the background. The newer lightweight deletes and updates are
   cheaper, but are still meant for occasional corrections, not constant
   row-by-row editing. The common workaround, `ReplacingMergeTree`, keeps every
   version of a row and removes duplicates only during background merges, at no
   guaranteed time. Every read then needs `FINAL` or a deduplicating query to
   avoid stale or duplicate rows.

4. **Read-your-writes consistency.** When a user logs in, the next request has
   to find their session. With async inserts, or on a replicated cluster where
   replicas catch up asynchronously, a write isn't guaranteed to be visible on
   the next read. Analytics tolerates a few seconds of lag; a login doesn't.

5. **Efficient point lookups and small writes.** ClickHouse's primary index is
   sparse, one entry per granule of 8,192 rows by default, so fetching one user
   by id reads at least a whole granule. Each insert also creates a new data
   part. Many tiny inserts, which is exactly what metadata produces, run into
   the "too many parts" error and add merge load. A B-tree index in an OLTP
   database answers "row with id X" in a few page reads and handles one-row
   writes easily.

6. **Integrity and lifecycle.** Metadata references other metadata: alerts point
   at dashboards, dashboards at sources, sources at connections. OLTP databases
   can enforce those links and manage them inside transactions. Telemetry, by
   contrast, is usually given a TTL and dropped after days or weeks, and
   telemetry clusters are routinely resized, rebuilt or wiped. Metadata should
   outlive all of that, and should be backed up on a different schedule.

There's also a reason specific to HyperDX. It's schema-agnostic and connects to
ClickHouse clusters you already run, sometimes with read-only credentials, and
sometimes several clusters at once. Which clusters to connect to, and with which
credentials, is itself metadata. It can't depend on a cluster that the metadata
is needed to find.

The general rule: **put each kind of data in the engine designed for its access
pattern.** Telemetry goes in ClickHouse, where columnar storage, compression and
vectorized scans make it fast and cheap. Metadata goes in a transactional
database, where constraints and transactions keep it correct. Upstream uses
MongoDB for that role; this fork uses SQLite.

## Features (from upstream)

HyperDX helps engineers find out why production is broken by searching and
visualizing logs, metrics, traces and session replays on top of any ClickHouse
cluster.

- Correlate and search logs, metrics, session replays and traces in one place
- Schema agnostic: works on top of your existing ClickHouse schema
- Full-text and property search syntax (for example `level:err`), with SQL
  optional
- Dashboards, event deltas and alerts
- Live tail of logs and traces
- OpenTelemetry supported out of the box
- An MCP server, an external REST API, and a terminal CLI and TUI (`hdx`)

Upstream documentation:
[clickhouse.com/docs/use-cases/observability/clickstack](https://clickhouse.com/docs/use-cases/observability/clickstack/overview).
Instrumentation and SDK guidance there applies unchanged, because the fork
doesn't change how telemetry is ingested or queried.

## Running the fork

Upstream's published images bundle MongoDB, so build this fork's images locally:

```bash
docker buildx bake --load
docker run -p 8080:8080 -p 4317:4317 -p 4318:4318 \
  -v hyperdx-data:/data hyperdx-all-in-one:sqlite
```

Then open http://localhost:8080 and register. The SQLite database lives at
`/data/hyperdx.db` on the `hyperdx-data` volume. Point your OpenTelemetry SDKs
at the collector on `http://localhost:4318`.

For source builds, running without Docker, backups and restricted networks, see
[Build and run](./docs/BUILD-AND-RUN.md). For working on the code, see
[CONTRIBUTING.md](./CONTRIBUTING.md) and [AGENTS.md](./AGENTS.md).

## Usage data

Like upstream, the API sends anonymized usage statistics to HyperDX unless you
set `USAGE_STATS_ENABLED=false`.

## License

[MIT](./LICENSE), the same as upstream. Copyright for upstream code remains with
its authors.
