import type { TSourceNoId } from '@hyperdx/common-utils/dist/types';

import { getDb } from '@/db';
import { newId } from '@/db/ids';
import * as alertHistories from '@/db/repos/alertHistories';
import * as alerts from '@/db/repos/alerts';
import * as connections from '@/db/repos/connections';
import * as dashboards from '@/db/repos/dashboards';
import * as savedSearches from '@/db/repos/savedSearches';
import * as sources from '@/db/repos/sources';
import * as webhooks from '@/db/repos/webhooks';

// Test setup inserts rows directly so route tests can exercise reads without
// coupling their fixtures to the endpoint that writes the same table.
type AlertFixtureInput = {
  team: { toString(): string };
  threshold: number;
  interval: alerts.AlertFields['interval'];
  [key: string]: unknown;
};
export function createAlertFixture(
  input: AlertFixtureInput[],
): alerts.AlertDoc[];
export function createAlertFixture(input: AlertFixtureInput): alerts.AlertDoc;
export function createAlertFixture(
  input: AlertFixtureInput | AlertFixtureInput[],
): alerts.AlertDoc | alerts.AlertDoc[] {
  if (Array.isArray(input)) return input.map(row => createAlertFixture(row));
  const { team, _id, ...row } = input;
  return alerts.create(
    String(team),
    row as alerts.AlertFields,
    _id == null ? undefined : String(_id),
  );
}

export function findAlertFixture(id: { toString(): string }) {
  return alerts.findById(id);
}

export function updateAlertFixture(
  id: { toString(): string },
  fields: Partial<alerts.AlertFields>,
) {
  const alert = alerts.findById(id);
  if (!alert) throw new Error(`Alert ${id} not found`);
  return alerts.update(id, alert.team, fields);
}

export function setAlertExecutionErrorsFixture(
  id: { toString(): string },
  errors: unknown[],
) {
  getDb()
    .prepare('UPDATE alerts SET executionErrors=? WHERE id=?')
    .run(JSON.stringify(errors), String(id));
}

export function createAlertHistoryFixture(
  input: alertHistories.HistoryInput[],
): alertHistories.HistoryDoc[];
export function createAlertHistoryFixture(
  input: alertHistories.HistoryInput,
): alertHistories.HistoryDoc;
export function createAlertHistoryFixture(
  input: alertHistories.HistoryInput | alertHistories.HistoryInput[],
): alertHistories.HistoryDoc | alertHistories.HistoryDoc[] {
  return Array.isArray(input)
    ? alertHistories.createMany(input)
    : alertHistories.create(input);
}

export function listAlertHistoryFixtures(alert: { toString(): string }) {
  return alertHistories
    .listByAlert(alert)
    .sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a._id.localeCompare(b._id),
    );
}

export function createConnectionFixture(input: {
  team: { toString(): string };
  [key: string]: unknown;
}) {
  const { team, ...row } = input;
  const created = connections.create(
    String(team),
    row as Partial<connections.ConnectionDoc>,
  );
  return connections.findByIdWithPassword(created.id, String(team))!;
}

export function createSourceFixture(input: {
  team: { toString(): string };
  [key: string]: unknown;
}) {
  const { team, ...row } = input;
  return sources.create(String(team), {
    ...row,
    connection: String(row.connection),
    ...(row._id == null ? {} : { _id: String(row._id) }),
  } as TSourceNoId);
}

export function findSourceFixture(id: { toString(): string }) {
  return sources.findById(String(id));
}

export function findConnectionFixture(
  id: { toString(): string },
  withPassword = false,
) {
  const row = getDb()
    .prepare('SELECT team FROM connections WHERE id = ?')
    .get(String(id)) as { team: string } | undefined;
  return row ? connections.findById(String(id), row.team, withPassword) : null;
}

export function deleteSourceFixture(id: { toString(): string }) {
  getDb().prepare('DELETE FROM sources WHERE id = ?').run(String(id));
}

export function deleteConnectionFixture(id: { toString(): string }) {
  getDb().prepare('DELETE FROM connections WHERE id = ?').run(String(id));
}

export function setSourceKindFixture(id: { toString(): string }, kind: string) {
  // sqlite-port: raw Source.collection.updateOne bypassed discriminator validation.
  getDb()
    .prepare('UPDATE sources SET kind = ? WHERE id = ?')
    .run(kind, String(id));
}

export function setSourceConnectionFixture(
  id: { toString(): string },
  connection: { toString(): string },
) {
  getDb()
    .prepare('UPDATE sources SET connection = ? WHERE id = ?')
    .run(String(connection), String(id));
}

export function setSourceTableFilterFixture(
  id: { toString(): string },
  expression: string,
) {
  // sqlite-port: LogSource.updateOne changed a discriminator-specific field.
  getDb()
    .prepare(
      "UPDATE sources SET config = json_set(config, '$.tableFilterExpression', ?) WHERE id = ?",
    )
    .run(expression, String(id));
}

// sqlite-port: Source.updateOne on a common field; replace keeps id and createdAt.
export function updateSourceFixture(
  id: { toString(): string },
  changes: Record<string, unknown>,
) {
  const source = sources.findById(String(id));
  if (!source) throw new Error(`Source ${String(id)} not found`);
  return sources.replace(source._id, source.team, {
    ...source,
    ...changes,
  } as TSourceNoId);
}

export function createSavedSearchFixture(input: {
  team: { toString(): string };
  source: { toString(): string };
  [key: string]: unknown;
}) {
  const { team, source, ...row } = input;
  return savedSearches.create(String(team), {
    ...row,
    source: String(source),
    ...(row._id == null ? {} : { _id: String(row._id) }),
    ...(row.createdBy == null ? {} : { createdBy: String(row.createdBy) }),
    ...(row.updatedBy == null ? {} : { updatedBy: String(row.updatedBy) }),
  } as savedSearches.SavedSearchInput);
}

export function findSavedSearchFixture(id: { toString(): string }) {
  const row = getDb()
    .prepare('SELECT team FROM savedsearches WHERE id = ?')
    .get(String(id)) as { team: string } | undefined;
  return row ? savedSearches.findById(String(id), row.team) : null;
}

export function setSavedSearchNameFixture(
  id: { toString(): string },
  name: string,
) {
  getDb()
    .prepare('UPDATE savedsearches SET name = ? WHERE id = ?')
    .run(name, String(id));
}

export function setSavedSearchUpdatedByFixture(
  id: { toString(): string },
  userId: { toString(): string },
) {
  getDb()
    .prepare('UPDATE savedsearches SET updatedBy = ? WHERE id = ?')
    .run(String(userId), String(id));
}

export function deleteSavedSearchFixture(id: { toString(): string }) {
  getDb().prepare('DELETE FROM savedsearches WHERE id = ?').run(String(id));
}

export function createWebhookFixture(input: {
  team: { toString(): string };
  [key: string]: unknown;
}) {
  const { team, _id, ...fields } = input;
  return webhooks.create(
    String(team),
    fields as webhooks.WebhookFields,
    _id == null ? undefined : String(_id),
  );
}

export function createDashboardFixture(input: {
  team: { toString(): string };
  [key: string]: unknown;
}) {
  const { team, ...fields } = input;
  return dashboards.create(String(team), {
    ...fields,
    ...(fields._id == null ? {} : { _id: String(fields._id) }),
    ...(fields.createdBy == null
      ? {}
      : { createdBy: String(fields.createdBy) }),
    ...(fields.updatedBy == null
      ? {}
      : { updatedBy: String(fields.updatedBy) }),
  } as dashboards.DashboardInput);
}

export function findDashboardFixture(id: { toString(): string }) {
  return dashboards.findByIdAnyTeam(String(id));
}

export function countAllDashboardFixtures() {
  return (
    getDb().prepare('SELECT count(*) AS n FROM dashboards').get() as {
      n: number;
    }
  ).n;
}

export function setDashboardUpdatedByFixture(
  id: { toString(): string },
  userId: { toString(): string },
) {
  getDb()
    .prepare('UPDATE dashboards SET updatedBy=? WHERE id=?')
    .run(String(userId), String(id));
}

export function setDashboardTileFixture(
  id: { toString(): string },
  fields: Record<string, unknown>,
) {
  // sqlite-port: Dashboard.updateOne $set on Mixed tiles bypassed route validation.
  const row = getDb()
    .prepare('SELECT tiles FROM dashboards WHERE id=?')
    .get(String(id)) as { tiles: string };
  const tiles = JSON.parse(row.tiles) as Record<string, unknown>[];
  for (const [path, value] of Object.entries(fields)) {
    const parts = path.split('.');
    const tile = tiles[Number(parts[1])];
    const target =
      parts[2] === 'config' ? (tile.config as Record<string, unknown>) : tile;
    target[parts[parts.length - 1]] = value;
  }
  getDb()
    .prepare('UPDATE dashboards SET tiles=? WHERE id=?')
    .run(JSON.stringify(tiles), String(id));
}

export function removeDashboardTileFixture(
  id: { toString(): string },
  tileId: string,
) {
  // sqlite-port: Dashboard.findByIdAndUpdate $pull removed a matching tile.
  const row = getDb()
    .prepare('SELECT tiles FROM dashboards WHERE id=?')
    .get(String(id)) as { tiles: string };
  const tiles = JSON.parse(row.tiles) as { id: string }[];
  getDb()
    .prepare('UPDATE dashboards SET tiles=? WHERE id=?')
    .run(JSON.stringify(tiles.filter(tile => tile.id !== tileId)), String(id));
}

export function upsertWebhookFixture(input: {
  team: { toString(): string };
  name: string;
  service: webhooks.WebhookService;
  [key: string]: unknown;
}) {
  const team = String(input.team);
  const old = webhooks.findByName(team, input.service, input.name);
  if (old) {
    const { team: _team, _id: _id, ...fields } = input;
    return webhooks.updateIfDestinationMatches(
      old.id,
      team,
      old.url,
      old.service,
      fields as webhooks.WebhookFields,
    )!;
  }
  return createWebhookFixture(input);
}

export function findWebhookFixture(id: { toString(): string }) {
  const row = getDb()
    .prepare('SELECT team FROM webhooks WHERE id = ?')
    .get(String(id)) as { team: string } | undefined;
  return row ? webhooks.findById(String(id), row.team) : null;
}

export function countWebhookFixtures() {
  return (
    getDb().prepare('SELECT count(*) AS n FROM webhooks').get() as { n: number }
  ).n;
}

export function listWebhookFixtures() {
  const teams = getDb().prepare('SELECT DISTINCT team FROM webhooks').all() as {
    team: string;
  }[];
  return teams.flatMap(({ team }) => webhooks.list(team));
}

export function setWebhookUrlFixture(id: { toString(): string }, url: string) {
  getDb().prepare('UPDATE webhooks SET url=? WHERE id=?').run(url, String(id));
}

export function deleteWebhookFixture(id: { toString(): string }) {
  getDb().prepare('DELETE FROM webhooks WHERE id=?').run(String(id));
}

export function createMalformedWebhookFixture(
  team: { toString(): string },
  service: string,
) {
  // sqlite-port: collection.insertOne bypassed the Mongoose service enum.
  getDb()
    .prepare(
      'INSERT INTO webhooks (id,team,name,service,createdAt,updatedAt) VALUES (?,?,?,?,?,?)',
    )
    .run(
      newId(),
      String(team),
      'Broken Webhook',
      service,
      Date.now(),
      Date.now(),
    );
}

export function deleteDashboardFixture(id: { toString(): string }) {
  getDb().prepare('DELETE FROM dashboards WHERE id=?').run(String(id));
}

export function setWebhookTitleEmojiFixture(
  id: { toString(): string },
  titleEmoji: boolean | undefined,
) {
  getDb()
    .prepare('UPDATE webhooks SET titleEmoji=? WHERE id=?')
    .run(titleEmoji == null ? null : Number(titleEmoji), String(id));
}

// sqlite-port: Alert.collection.insertOne bypassed schema defaults; this
// leaves state, source and tags to the column defaults instead.
export function insertLegacyAlertFixture(input: {
  team: { toString(): string };
  displayName: string;
  threshold: number;
  interval: string;
  thresholdType: string;
  channel: Record<string, unknown>;
}) {
  const id = newId();
  const stamp = Date.now();
  getDb()
    .prepare(
      `INSERT INTO alerts
      (id,team,displayName,threshold,interval,thresholdType,channel,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      String(input.team),
      input.displayName,
      input.threshold,
      input.interval,
      input.thresholdType,
      JSON.stringify(input.channel),
      stamp,
      stamp,
    );
  return id;
}

export function clearAlertHistoryGroupValuesFixture(alert: {
  toString(): string;
}) {
  getDb()
    .prepare('UPDATE alerthistories SET groupValues = NULL WHERE alert = ?')
    .run(String(alert));
}
