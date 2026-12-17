import { displayTypeSupportsRawSqlAlerts } from '@hyperdx/common-utils/dist/core/utils';
import { isRawSqlSavedChartConfig } from '@hyperdx/common-utils/dist/guards';
import { RawSqlSavedChartConfig, Tile } from '@hyperdx/common-utils/dist/types';
import ms from 'ms';
import { serializeError } from 'serialize-error';
import { URLSearchParams } from 'url';

import { ClickhouseClient } from '@/clickhouse';
import * as config from '@/config';
import { LOCAL_APP_TEAM } from '@/controllers/team';
import { closeDb, openDb, withTransaction } from '@/db';
import { normalizeId } from '@/db/ids';
import { migrate } from '@/db/migrate';
import * as historiesRepo from '@/db/repos/alertHistories';
import * as alertsRepo from '@/db/repos/alerts';
import * as connectionsRepo from '@/db/repos/connections';
import * as dashboardsRepo from '@/db/repos/dashboards';
import * as savedSearchesRepo from '@/db/repos/savedSearches';
import type { SourceDoc } from '@/db/repos/sources';
import * as sourcesRepo from '@/db/repos/sources';
import type { WebhookLike as IWebhook } from '@/db/repos/webhooks';
import * as webhooksRepo from '@/db/repos/webhooks';
import { pruneExpired } from '@/db/retention';
import {
  AlertSource,
  AlertState,
  type IAlert,
  type IAlertError,
} from '@/models/alert';
import { IAlertHistory, IAlertHistoryAnalytics } from '@/models/alertHistory';
import type { ObjectId } from '@/models/ids';
import {
  alertHasGroupBy,
  computeHistoryMapKey,
  doesExceedThreshold,
  getAlertWindowStart,
  getConsecutiveWindowHistories,
  getLatestAlertHistories,
  getPreviousAlertHistories,
  type LatestAlertHistory,
} from '@/tasks/checkAlerts';
import { findAlertEvaluator } from '@/tasks/checkAlerts/evaluators';
import {
  type AlertConnection,
  type AlertDetails,
  type AlertProvider,
  type AlertTask,
  AlertTaskType,
  type SavedSearchLike,
} from '@/tasks/checkAlerts/providers';
import { MappedOmit } from '@/tasks/types';
import { convertMsToGranularityString } from '@/utils/common';
import logger from '@/utils/logger';

type PartialAlertDetails = MappedOmit<AlertDetails, 'previousMap'>;

async function getSavedSearchDetails(
  alert: IAlert,
): Promise<[AlertConnection, PartialAlertDetails] | []> {
  const savedSearchId = alert.savedSearch;
  const savedSearch = savedSearchesRepo.findById(
    String(savedSearchId),
    String(alert.team),
  );

  if (!savedSearch) {
    logger.error({
      message: 'savedSearch not found',
      savedSearchId,
      alertId: alert.id,
    });
    return [];
  }

  const source = sourcesRepo.findById(
    String(savedSearch.source),
    String(alert.team),
  );
  if (!source) return [];
  const connId = source.connection;
  const conn = connectionsRepo.findByIdWithPassword(connId, String(alert.team));
  if (!conn) {
    logger.error({
      message: 'connection not found',
      alertId: alert.id,
      connId,
      savedSearchId,
    });
    return [];
  }

  return [
    conn,
    {
      alert,
      source,
      taskType: AlertTaskType.SAVED_SEARCH,
      savedSearch,
    },
  ];
}

/**
 * Load the optional source a raw-SQL config references for macro metadata
 * ($__sourceTable, metricTables). Write-path validation guarantees the source
 * belongs to the config's connection at save time, but a source can be moved
 * to a different connection afterwards. The query always executes through the
 * config's pinned connection, so metadata from a moved source would silently
 * target the wrong database (when the same table exists there) or fail
 * confusingly. Drop it instead, with a warning: templates that don't use
 * source macros keep evaluating correctly, and templates that do fail with a
 * visible query error recorded on the alert.
 */
async function getRawSqlSourceMetadata(
  alert: IAlert,
  chartConfig: RawSqlSavedChartConfig,
): Promise<SourceDoc | undefined> {
  if (!chartConfig.source) {
    return undefined;
  }
  const sourceDoc = sourcesRepo.findById(
    chartConfig.source,
    String(alert.team),
  );
  if (!sourceDoc) {
    return undefined;
  }
  // sqlite-port: ObjectId.equals on Mongo refs becomes normalized hex
  // comparison, including uppercase representations.
  if (
    normalizeId(String(sourceDoc.connection)) !==
    normalizeId(chartConfig.connection)
  ) {
    logger.warn({
      message:
        'raw sql alert source has moved to a different connection; ignoring its metadata',
      alertId: alert.id,
      sourceId: chartConfig.source,
      sourceConnectionId: String(sourceDoc.connection),
      configConnectionId: chartConfig.connection,
    });
    return undefined;
  }
  return sourceDoc;
}

async function getTileDetails(
  alert: IAlert,
): Promise<[AlertConnection, PartialAlertDetails] | []> {
  const dashboardId = alert.dashboard;
  const tileId = alert.tileId;

  const dashboard = dashboardsRepo.findById(
    String(dashboardId),
    String(alert.team),
  );
  if (!dashboard) {
    logger.error({
      message: 'dashboard not found',
      dashboardId,
      alertId: alert.id,
    });
    return [];
  }

  const tile = dashboard.tiles?.find((t: Tile) => t.id === tileId);
  if (!tile) {
    logger.error({
      message: 'tile matching alert not found',
      tileId,
      dashboardId: dashboard._id,
      alertId: alert.id,
    });
    return [];
  }

  if (isRawSqlSavedChartConfig(tile.config)) {
    if (!displayTypeSupportsRawSqlAlerts(tile.config.displayType)) {
      logger.warn({
        tileId,
        dashboardId: dashboard._id,
        alertId: alert.id,
        message:
          'skipping alert with raw sql chart config, only line/bar display types are supported',
      });
      return [];
    }

    // Raw SQL tiles store connection ID directly on the config
    const connection = connectionsRepo.findByIdWithPassword(
      tile.config.connection,
      String(alert.team),
    );

    if (!connection) {
      logger.error({
        message: 'connection not found for raw sql tile',
        connectionId: tile.config.connection,
        tileId,
        dashboardId: dashboard._id,
        alertId: alert.id,
      });
      return [];
    }

    // Optionally look up source for filter/macro metadata
    const source = await getRawSqlSourceMetadata(alert, tile.config);

    return [
      connection,
      {
        alert,
        source,
        taskType: AlertTaskType.TILE,
        tile,
        dashboard,
      },
    ];
  }

  const source = sourcesRepo.findById(tile.config.source!, String(alert.team));
  if (!source) {
    logger.error({
      message: 'source not found',
      sourceId: tile.config.source,
      tileId,
      dashboardId: dashboard._id,
      alertId: alert.id,
    });
    return [];
  }

  const connection = connectionsRepo.findByIdWithPassword(
    source.connection,
    String(alert.team),
  );
  if (!connection) {
    logger.error({
      message: 'connection not found',
      alertId: alert.id,
      tileId,
      dashboardId: dashboard._id,
      sourceId: source.id,
    });
    return [];
  }

  return [
    connection,
    {
      alert,
      source,
      taskType: AlertTaskType.TILE,
      tile,
      dashboard,
    },
  ];
}

async function getInlineAlertDetails(
  alert: IAlert,
): Promise<[AlertConnection, PartialAlertDetails] | []> {
  const chartConfig = alert.chartConfig;
  if (chartConfig == null) {
    logger.error({
      message: 'inline alert has no chartConfig',
      alertId: alert.id,
    });
    return [];
  }

  if (isRawSqlSavedChartConfig(chartConfig)) {
    if (!displayTypeSupportsRawSqlAlerts(chartConfig.displayType)) {
      logger.warn({
        alertId: alert.id,
        message:
          'skipping inline alert with raw sql chart config, only line/bar/number display types are supported',
      });
      return [];
    }

    // Raw SQL configs store the connection ID directly
    const connection = connectionsRepo.findByIdWithPassword(
      chartConfig.connection,
      String(alert.team),
    );

    if (!connection) {
      logger.error({
        message: 'connection not found for raw sql inline alert',
        connectionId: chartConfig.connection,
        alertId: alert.id,
      });
      return [];
    }

    // Optionally look up source for filter/macro metadata
    const source = await getRawSqlSourceMetadata(alert, chartConfig);

    return [
      connection,
      {
        alert,
        source,
        taskType: AlertTaskType.INLINE,
        chartConfig,
      },
    ];
  }

  const source = sourcesRepo.findById(chartConfig.source!, String(alert.team));
  if (!source) {
    logger.error({
      message: 'source not found',
      sourceId: chartConfig.source,
      alertId: alert.id,
    });
    return [];
  }

  const connection = connectionsRepo.findByIdWithPassword(
    source.connection,
    String(alert.team),
  );
  if (!connection) {
    logger.error({
      message: 'connection not found',
      alertId: alert.id,
      sourceId: source.id,
    });
    return [];
  }

  return [
    connection,
    {
      alert,
      source,
      taskType: AlertTaskType.INLINE,
      chartConfig,
    },
  ];
}

async function resolveAlertDetails(
  alert: IAlert,
): Promise<[AlertConnection, PartialAlertDetails]> {
  if (!alert.source) {
    throw new Error('alert does not have a source');
  }

  if (config.IS_LOCAL_APP_MODE) {
    alert.team = LOCAL_APP_TEAM.id;
  }

  let conn: AlertConnection | undefined;
  let details: PartialAlertDetails | undefined;
  switch (alert.source) {
    case AlertSource.SAVED_SEARCH:
      [conn, details] = await getSavedSearchDetails(alert);
      break;

    case AlertSource.TILE:
      [conn, details] = await getTileDetails(alert);
      break;

    case AlertSource.INLINE:
      [conn, details] = await getInlineAlertDetails(alert);
      break;

    default:
      throw new Error(`unsupported source: ${alert.source}`);
  }

  if (!details) {
    throw new Error('failed to fetch alert details');
  }

  if (!conn) {
    throw new Error('failed to fetch alert connection');
  }

  return [conn, details];
}

async function loadAlerts(): Promise<AlertTask[]> {
  const groupedTasks = new Map<string, AlertTask>();

  const alerts = alertsRepo.list();

  const now = new Date();

  const resolved: {
    alert: IAlert;
    conn: AlertConnection;
    details: PartialAlertDetails;
  }[] = [];
  for (const alert of alerts) {
    try {
      const [conn, details] = await resolveAlertDetails(alert);
      resolved.push({ alert, conn, details });
    } catch (e) {
      logger.error({
        message: `failed to load alert: ${e}`,
        alertId: alert.id,
        team: alert.team,
        channel: alert.channel,
        provider: 'default',
      });
    }
  }

  // Due-ness gate (HDX-4791): a cheap lookup per (in-scope) alert decides
  // whether the alert was already evaluated in the current window. Only alerts
  // that are actually due pay for the per-group history range scan.
  const latestHistories = await getLatestAlertHistories(
    resolved.map(({ alert }) => alert.id),
    now,
  );

  const dueAlertsWithHistory: IAlert[] = [];
  const dueGroupedAlerts: IAlert[] = [];
  const dueNonGroupedAlerts: {
    alert: IAlert;
    latest: NonNullable<ReturnType<(typeof latestHistories)['get']>>;
  }[] = [];
  const gatedAlerts: {
    alert: IAlert;
    latest: NonNullable<ReturnType<(typeof latestHistories)['get']>>;
  }[] = [];
  let noHistoryCount = 0;
  for (const { alert, details } of resolved) {
    const latest = latestHistories.get(alert.id);
    if (!latest) {
      // Never evaluated (or history expired): the alert is due, but there is
      // no previous state to fetch.
      noHistoryCount += 1;
      continue;
    }
    if (wasEvaluatedInCurrentWindow(alert, latest, now)) {
      // Already evaluated in the current window — processAlert will skip it.
      gatedAlerts.push({ alert, latest });
      continue;
    }
    dueAlertsWithHistory.push(alert);
    // Non-grouped alerts only need the latest row, which the gate already
    // fetched; only grouped alerts pay for the per-group range scan (its
    // lookback also serves stale-group auto-resolve).
    if (alertHasGroupBy(details)) {
      dueGroupedAlerts.push(alert);
    } else {
      dueNonGroupedAlerts.push({ alert, latest });
    }
  }

  // When a value of 0 does not breach the threshold, every group whose last
  // row is ALERT or PENDING has a row in the alert's last evaluation: the
  // threshold path of processAlert writes an OK row for each such group
  // missing from the data. A previous OK row only matters for its createdAt,
  // which the last evaluation also has. So these alerts read only that
  // evaluation (below), one row per group, instead of scanning every row in
  // the lookback. A registered evaluator does not run that loop, and an
  // evaluator lookup or threshold check that throws is left for processAlert
  // to report, so these keep the scan. So does an alert whose last evaluation
  // did not run that loop (its threshold or evaluator changed since, or it
  // predates the flag): the scan finds the groups that evaluation left out.
  const needsLookbackScan = (alert: IAlert) => {
    if (!latestHistories.get(alert.id)?.includesFiringGroups) {
      return true;
    }
    try {
      return findAlertEvaluator(alert) != null || doesExceedThreshold(alert, 0);
    } catch (e) {
      logger.error(
        { alertId: alert.id, error: serializeError(e) },
        'Failed to check whether a grouped alert needs the history scan',
      );
      return true;
    }
  };
  const [previousAlerts, recentHistoryMap] = await Promise.all([
    getPreviousAlertHistories(dueGroupedAlerts.filter(needsLookbackScan), now),
    getConsecutiveWindowHistories(dueAlertsWithHistory, now),
  ]);

  // Seed non-grouped previous state from the gate row — identical to what
  // the range scan would reduce to.
  for (const { alert, latest } of dueNonGroupedAlerts) {
    previousAlerts.set(computeHistoryMapKey(alert.id, latest.group || ''), {
      _id: alert.id,
      createdAt: latest.createdAt,
      state: latest.state,
      group: latest.group,
      fired: latest.fired,
      lastNotifiedAt: latest.lastNotifiedAt,
    });
  }

  // Read the rows of the last evaluation (one per group, all sharing its
  // createdAt) for the grouped alerts not scanned above, and for those whose
  // latest row is older than their scan window, which get no rows back. The
  // evaluation then starts from it and every group keeps its previous state.
  for (const alert of dueGroupedAlerts) {
    const latest = latestHistories.get(alert.id);
    if (
      !latest ||
      previousAlerts.has(computeHistoryMapKey(alert.id, latest.group || ''))
    ) {
      continue;
    }
    try {
      const windows = historiesRepo.groupedWindows({
        alert: alert.id,
        from: latest.createdAt,
        to: latest.createdAt,
        limit: 1,
        excludeErrors: true,
      });
      const rows = windows[0]?.rows ?? [];
      for (const row of rows) {
        previousAlerts.set(computeHistoryMapKey(alert.id, row.group || ''), {
          _id: alert.id,
          createdAt: row.createdAt,
          state: row.state,
          group: row.group,
          fired: row.fired,
          lastNotifiedAt: row.lastNotifiedAt,
          groupValues: row.groupValues,
        });
      }
    } catch (e) {
      logger.error(
        { alertId: alert.id, error: serializeError(e) },
        'failed to load previous grouped alert history',
      );
    }
  }

  // Seed a sentinel entry for each gated alert so processAlert's
  // shouldSkipAlertCheck sees a history row in the current window and skips
  // the evaluation exactly as before (including the skipped_window metric).
  for (const { alert, latest } of gatedAlerts) {
    previousAlerts.set(alert.id, {
      _id: alert.id,
      createdAt: latest.createdAt,
      state: latest.state,
    });
  }

  logger.info(
    {
      alertCount: alerts.length,
      dueCount: dueAlertsWithHistory.length,
      dueGroupedCount: dueGroupedAlerts.length,
      gatedCount: gatedAlerts.length,
      noHistoryCount,
    },
    'Loaded alert histories with due-ness gating',
  );

  for (const { conn, details } of resolved) {
    if (!groupedTasks.has(conn.id)) {
      groupedTasks.set(conn.id, { alerts: [], conn, now });
    }
    groupedTasks.get(conn.id)!.alerts.push({
      ...details,
      previousMap: previousAlerts,
      recentHistoryMap,
    });
  }

  // Flatten out our groupings for execution
  return Array.from(groupedTasks.values());
}

export default class DefaultAlertProvider implements AlertProvider {
  async init() {
    openDb();
    migrate();
    pruneExpired();
  }

  async asyncDispose() {
    closeDb();
  }

  async getAlertTasks(): Promise<AlertTask[]> {
    return loadAlerts();
  }

  buildLogSearchLink({
    endTime,
    savedSearch,
    startTime,
  }: {
    endTime: Date;
    savedSearch: SavedSearchLike;
    startTime: Date;
  }): string {
    const url = new URL(`${config.FRONTEND_URL}/search/${savedSearch.id}`);
    const queryParams = new URLSearchParams({
      from: startTime.getTime().toString(),
      to: endTime.getTime().toString(),
      isLive: 'false',
    });
    url.search = queryParams.toString();
    return url.toString();
  }

  buildChartLink({
    dashboardId,
    endTime,
    granularity,
    startTime,
    tileId,
  }: {
    dashboardId: string;
    endTime: Date;
    granularity: string;
    startTime: Date;
    tileId?: string;
  }): string {
    const url = new URL(`${config.FRONTEND_URL}/dashboards/${dashboardId}`);
    // extend both start and end time by 7x granularity
    const from = (startTime.getTime() - ms(granularity) * 7).toString();
    const to = (endTime.getTime() + ms(granularity) * 7).toString();
    const queryParams = new URLSearchParams({
      from,
      granularity: convertMsToGranularityString(ms(granularity)),
      to,
    });
    if (tileId) {
      queryParams.set('highlightedTileId', tileId);
    }
    url.search = queryParams.toString();
    return url.toString();
  }

  buildAlertDetailsLink({
    alertId,
    endTime,
    granularity,
    startTime,
  }: {
    alertId: string;
    endTime: Date;
    granularity: string;
    startTime: Date;
  }): string {
    const url = new URL(`${config.FRONTEND_URL}/alerts/${alertId}`);
    // Extend both start and end time by 7x granularity, matching the
    // dashboard link so the alerting window has surrounding context.
    const from = (startTime.getTime() - ms(granularity) * 7).toString();
    const to = (endTime.getTime() + ms(granularity) * 7).toString();
    url.search = new URLSearchParams({ from, to }).toString();
    return url.toString();
  }

  async updateAlertState(
    alertId: string,
    histories: IAlertHistory[],
    errors: IAlertError[],
    evaluatedDateRange?: [Date, Date],
  ) {
    const finalState = histories.some(h => h.state === AlertState.ALERT)
      ? AlertState.ALERT
      : histories.some(h => h.state === AlertState.PENDING)
        ? AlertState.PENDING
        : AlertState.OK;
    const evaluationWindowStart = histories[0]?.createdAt;
    // sqlite-port: Mongo's partial Promise.allSettled history writes and
    // separate state update become one atomic evaluation transaction.
    withTransaction(() => {
      historiesRepo.createMany(histories);
      const alert = alertsRepo.findById(alertId);
      if (!alert) throw new Error(`Alert ${alertId} not found`);
      alertsRepo.update(alertId, alert.team, {
        state: finalState,
        executionErrors: errors,
      });
      if (evaluationWindowStart != null && histories.length > 0) {
        historiesRepo.deleteErrors(
          alertId,
          evaluationWindowStart,
          evaluatedDateRange?.[0],
        );
        if (errors.length > 0) {
          historiesRepo.upsertError(
            alertId,
            evaluationWindowStart,
            errors,
            histories[0]?.analytics,
          );
        }
      }
    });
  }

  async recordAlertErrors(
    alertId: string,
    errors: IAlertError[],
    evaluationWindowStart?: Date,
    analytics?: IAlertHistoryAnalytics,
  ) {
    withTransaction(() => {
      const alert = alertsRepo.findById(alertId);
      if (!alert) throw new Error(`Alert ${alertId} not found`);
      alertsRepo.update(alertId, alert.team, { executionErrors: errors });
      if (evaluationWindowStart != null) {
        historiesRepo.upsertError(
          alertId,
          evaluationWindowStart,
          errors,
          analytics,
        );
      }
    });
  }

  async getWebhooks(teamId: string | ObjectId) {
    const webhooks = webhooksRepo.list(String(teamId));
    return new Map<string, IWebhook>(webhooks.map(w => [w.id, w]));
  }

  async getClickHouseClient(
    { host, username, password, id }: AlertConnection,
    requestTimeout?: number,
  ): Promise<ClickhouseClient> {
    if (!password && password !== '') {
      logger.info({
        message: `connection password not found`,
        connectionId: id,
        provider: 'default',
      });
    }

    return new ClickhouseClient({
      host,
      username,
      password,
      application: `hyperdx-alerts ${config.CODE_VERSION}`,
      requestTimeout: requestTimeout ?? 30_000,
      // Fallback for anything outside a per-alert scope.
      attribution: { surface: 'alert' },
      maxOpenConnections: config.CHECK_ALERTS_MAX_OPEN_CONNECTIONS,
    });
  }
}

/**
 * Whether the alert's latest history row is from the window processAlert would
 * evaluate now, i.e. processAlert will skip it. A failing evaluator lookup
 * counts as due so processAlert can record the error on that alert.
 */
function wasEvaluatedInCurrentWindow(
  alert: IAlert,
  latest: LatestAlertHistory,
  now: Date,
): boolean {
  try {
    return (
      latest.createdAt.getTime() === getAlertWindowStart(alert, now).getTime()
    );
  } catch (e) {
    logger.error(
      { alertId: alert.id, error: serializeError(e) },
      'Failed to compute alert window start for history gating',
    );
    return false;
  }
}
