import {
  configDependsOnReferenceVariable,
  displayTypeSupportsBuilderAlerts,
  displayTypeSupportsRawSqlAlerts,
  isFormulaSourceKind,
  savedChartConfigSupportsAlerts,
  validateRawSqlForAlert,
} from '@hyperdx/common-utils/dist/core/utils';
import {
  isPromqlSavedChartConfig,
  isRawSqlSavedChartConfig,
} from '@hyperdx/common-utils/dist/guards';
import { isRangeThresholdType } from '@hyperdx/common-utils/dist/types';
import { groupBy } from 'lodash';
import { z } from 'zod/v3';

import { recordOnboardingTaskCompletion } from '@/controllers/user';
import { isId, normalizeId } from '@/db/ids';
import * as alertsRepo from '@/db/repos/alerts';
import * as connectionsRepo from '@/db/repos/connections';
import * as dashboardsRepo from '@/db/repos/dashboards';
import * as savedSearchesRepo from '@/db/repos/savedSearches';
import * as sourcesRepo from '@/db/repos/sources';
import type { UserDoc as IUser } from '@/db/repos/users';
import { hydrateUsers } from '@/db/repos/users';
import * as webhooksRepo from '@/db/repos/webhooks';
import {
  AlertChannel,
  AlertSource,
  getAlertChannels,
  IAlert,
} from '@/models/alert';
import { IDashboard } from '@/models/dashboard';
import type { ObjectId } from '@/models/ids';
import { ISavedSearch } from '@/models/savedSearch';
import { type AlertRefs, deriveAlertDisplayFields } from '@/utils/alerts';
import { Api400Error } from '@/utils/errors';
import { internalAlertSchema, objectIdSchema } from '@/utils/zod';

export type AlertInput = Omit<
  IAlert,
  | 'id'
  | 'channel'
  | 'scheduleStartAt'
  | 'savedSearchId'
  | 'createdAt'
  | 'createdBy'
  | 'updatedAt'
  | 'team'
  | 'state'
> & {
  id?: string;
  // Exactly one of channel/channels is provided (enforced by alertSchema);
  // `channels` flows in optionally via IAlert.
  channel?: AlertChannel;
  // Replace the Date-type fields from IAlert
  scheduleStartAt?: string | null;
  // Replace the ObjectId-type fields from IAlert
  savedSearchId?: string;
  dashboardId?: string;
};

const validateObjectId = (id: string | undefined, message: string) => {
  if (objectIdSchema.safeParse(id).success === false) {
    throw new Api400Error(message);
  }
};

export const validateAlertInput = async (
  teamId: ObjectId,
  alertInput: Pick<
    AlertInput,
    | 'source'
    | 'dashboardId'
    | 'tileId'
    | 'savedSearchId'
    | 'chartConfig'
    | 'channel'
    | 'channels'
  >,
) => {
  const refs: AlertRefs = {};

  if (alertInput.source === AlertSource.TILE) {
    validateObjectId(alertInput.dashboardId, 'Invalid dashboard ID');

    const dashboard = dashboardsRepo.findById(
      String(alertInput.dashboardId),
      String(teamId),
    );

    if (dashboard == null) {
      throw new Api400Error('Dashboard not found');
    }
    refs.dashboard = dashboard;

    const tile = dashboard.tiles.find(tile => tile.id === alertInput.tileId);

    if (tile == null) {
      throw new Api400Error('Tile not found');
    }

    // The alert checker cannot evaluate these tiles, so the alert would never run.
    if (
      tile.config != null &&
      !savedChartConfigSupportsAlerts(tile.config, dashboard.filters)
    ) {
      if (configDependsOnReferenceVariable(tile.config, dashboard.filters)) {
        throw new Api400Error(
          'Alerts are not supported on tiles that use a data source or connection variable',
        );
      }
      if (isPromqlSavedChartConfig(tile.config)) {
        throw new Api400Error('Alerts are not supported on PromQL tiles');
      }
      const tileKind = isRawSqlSavedChartConfig(tile.config)
        ? 'Raw SQL tiles'
        : 'dashboard tiles';
      throw new Api400Error(
        `Alerts on ${tileKind} are only supported for Line, Stacked Bar, or Number display types`,
      );
    }

    if (tile.config != null && isRawSqlSavedChartConfig(tile.config)) {
      const { errors } = validateRawSqlForAlert(tile.config);
      if (errors.length > 0) {
        throw new Api400Error(
          `Raw SQL alert query is invalid: ${errors.join(', ')}`,
        );
      }
    }
  }

  if (alertInput.source === AlertSource.SAVED_SEARCH) {
    validateObjectId(alertInput.savedSearchId, 'Invalid saved search ID');

    const savedSearch = savedSearchesRepo.findById(
      alertInput.savedSearchId!,
      String(teamId),
    );

    if (savedSearch == null) {
      throw new Api400Error('Saved search not found');
    }
    refs.savedSearch = savedSearch;
  }

  if (alertInput.source === AlertSource.INLINE) {
    const chartConfig = alertInput.chartConfig;
    if (chartConfig == null) {
      throw new Api400Error('Chart config is required');
    }

    if (isRawSqlSavedChartConfig(chartConfig)) {
      if (!displayTypeSupportsRawSqlAlerts(chartConfig.displayType)) {
        throw new Api400Error(
          'Alerts on Raw SQL charts are only supported for Line, Stacked Bar, or Number display types',
        );
      }

      const { errors } = validateRawSqlForAlert(chartConfig);
      if (errors.length > 0) {
        throw new Api400Error(
          `Raw SQL alert query is invalid: ${errors.join(', ')}`,
        );
      }

      // Raw SQL configs carry the connection directly; the source reference
      // is optional metadata for macro expansion ($__sourceTable).
      validateObjectId(chartConfig.connection, 'Invalid connection ID');
      const connection = connectionsRepo.findById(
        chartConfig.connection,
        teamId.toString(),
      );
      if (connection == null) {
        throw new Api400Error('Connection not found');
      }
      if (chartConfig.source) {
        validateObjectId(chartConfig.source, 'Invalid source ID');
        const source = sourcesRepo.findById(
          chartConfig.source,
          teamId.toString(),
        );
        if (source == null) {
          throw new Api400Error('Source not found');
        }
        // The worker executes the query through chartConfig.connection while
        // expanding $__sourceTable/metricTables from this source. Accepting a
        // source on a different (even team-owned) connection would query the
        // wrong database — silently wrong values when the table also exists
        // there, repeated query failures when it does not.
        //
        // sqlite-port: ObjectId.equals on Mongo refs becomes normalized hex
        // comparison, so uppercase IDs remain equivalent.
        if (
          normalizeId(String(source.connection)) !==
          normalizeId(chartConfig.connection)
        ) {
          throw new Api400Error(
            'Source does not belong to the specified connection',
          );
        }
      }
    } else {
      // Builder configs: same display types the alert task can evaluate as a
      // time series (mirrors the tile-alert rules).
      if (!displayTypeSupportsBuilderAlerts(chartConfig.displayType)) {
        throw new Api400Error(
          'Inline chart alerts are only supported for Line, Stacked Bar, or Number display types',
        );
      }

      validateObjectId(chartConfig.source, 'Invalid source ID');
      const source = sourcesRepo.findById(
        chartConfig.source!,
        teamId.toString(),
      );
      if (source == null) {
        throw new Api400Error('Source not found');
      }

      // Same formula source-kind gate as dashboard tiles ("Add Formula" is
      // disabled in the editor for these kinds), so the API cannot persist a
      // config the editor refuses.
      if (
        'formulas' in chartConfig &&
        (chartConfig.formulas?.length ?? 0) > 0 &&
        !isFormulaSourceKind(source.kind)
      ) {
        throw new Api400Error(
          'Alerts with formulas require a Metric, Log, or Trace source',
        );
      }
    }
  }

  const channels = getAlertChannels(alertInput);
  if (channels.length === 0) {
    throw new Api400Error('At least one notification channel is required');
  }

  const webhookIds = channels
    .filter(c => c.type === 'webhook')
    .map(c => c.webhookId);
  for (const webhookId of webhookIds) {
    validateObjectId(webhookId, 'Invalid webhook ID');
  }
  const uniqueIds = [...new Set(webhookIds)];
  const found = webhooksRepo.countIds(String(teamId), uniqueIds);
  if (found !== uniqueIds.length) {
    throw new Api400Error('Webhook not found');
  }

  return refs;
};

// Exported for unit testing the channel-mirroring invariant (see
// controllers/__tests__/alerts.test.ts) -- otherwise only used internally.
export const makeAlert = (
  alert: AlertInput,
  userId?: ObjectId,
  refs: AlertRefs = {},
): Partial<IAlert> => {
  // Preserve existing DB value when scheduleStartAt is omitted from updates
  // (undefined), while still allowing explicit clears via null.
  const hasScheduleStartAt = alert.scheduleStartAt !== undefined;
  // If scheduleStartAt is explicitly provided, offset-based alignment is ignored.
  // Force persisted offset to 0 so updates can't leave stale non-zero offsets.
  // If scheduleStartAt is explicitly cleared and offset is omitted, also reset
  // to 0 to avoid preserving stale values from older documents.
  const normalizedScheduleOffsetMinutes =
    hasScheduleStartAt && alert.scheduleStartAt != null
      ? 0
      : hasScheduleStartAt && alert.scheduleOffsetMinutes == null
        ? 0
        : alert.scheduleOffsetMinutes;
  const isSavedSearch = alert.source === AlertSource.SAVED_SEARCH;
  const isTile = alert.source === AlertSource.TILE;
  const isInline = alert.source === AlertSource.INLINE;
  const channels = getAlertChannels(alert);
  // If the input explicitly provides a non-null value, persist it. If the input omits the
  // field and a referenced entity is available, persist the value derived from the referenced entity.
  // Otherwise, null.
  const derivedDisplay = deriveAlertDisplayFields(alert, refs);
  const displayName = alert.displayName ?? derivedDisplay.displayName ?? null;
  const tags = alert.tags ?? derivedDisplay.tags ?? null;

  return {
    // `channels` is canonical; `channel` mirrors channels[0] so readers that
    // predate multi-channel support (older task runners mid-rollout) still
    // notify the first target.
    channel: channels[0] ?? { type: null },
    channels,
    interval: alert.interval,
    ...(normalizedScheduleOffsetMinutes != null && {
      scheduleOffsetMinutes: normalizedScheduleOffsetMinutes,
    }),
    ...(hasScheduleStartAt && {
      scheduleStartAt:
        alert.scheduleStartAt == null ? null : new Date(alert.scheduleStartAt),
    }),
    source: alert.source,
    threshold: alert.threshold,
    // Omitted rather than set to undefined for a non-range comparator, so
    // updateAlert can $unset the path. Writing null instead would surface on
    // the create/update responses, which return the document directly, and a
    // client round-tripping one back into an update would fail validation.
    ...(isRangeThresholdType(alert.thresholdType) && {
      thresholdMax: alert.thresholdMax,
    }),
    thresholdType: alert.thresholdType,
    ...(userId && { createdBy: userId }),

    // Message template
    // Coerce undefined to null so Mongoose clears the field on update.
    // https://mongoosejs.com/docs/migrating_to_6.html#removed-omitundefined
    name: alert.name ?? null,
    message: alert.message ?? null,
    note: alert.note ?? null,

    displayName,
    tags,

    // Log alerts
    savedSearch: isSavedSearch
      ? ((alert.savedSearchId ?? null) as unknown as ObjectId)
      : null,
    groupBy: isSavedSearch ? (alert.groupBy ?? null) : null,
    // Tile alerts
    dashboard: isTile
      ? ((alert.dashboardId ?? null) as unknown as ObjectId)
      : null,
    tileId: isTile ? (alert.tileId ?? null) : null,

    // Inline alerts
    chartConfig: isInline ? (alert.chartConfig ?? null) : null,

    // Multi-window alerting
    numConsecutiveWindows: alert.numConsecutiveWindows ?? null,
    renotifyIntervalMinutes: alert.renotifyIntervalMinutes ?? null,
  };
};

// makeAlert omits thresholdMax for a non-range comparator, and Mongoose drops
// an omitted key from an update rather than clearing the path, so the bound has
// to be unset explicitly or an alert edited off `between` keeps a stale one and
// reports a range condition it no longer has. Every update path needs this;
// $unset is ignored on an upsert insert, so it is safe there too.
const makeAlertUpdate = (
  alertInput: AlertInput,
  userId?: ObjectId,
  refs: AlertRefs = {},
) => ({
  $set: makeAlert(alertInput, userId, refs),
  ...(!isRangeThresholdType(alertInput.thresholdType) && {
    $unset: { thresholdMax: 1 },
  }),
});

export const createAlert = async (
  teamId: ObjectId,
  alertInput: z.infer<typeof internalAlertSchema>,
  userId: ObjectId,
  refs: AlertRefs = {},
) => {
  const alert = alertsRepo.create(
    teamId,
    makeAlert(alertInput, userId, refs) as alertsRepo.AlertFields,
  );
  recordOnboardingTaskCompletion(userId, 'alert');
  return alert;
};

// create an update alert function based off of the above create alert function
export const updateAlert = async (
  id: string,
  teamId: ObjectId,
  alertInput: AlertInput,
  refs: AlertRefs = {},
  userId?: ObjectId,
) => {
  // should consider clearing AlertHistory when updating an alert?
  const alert = alertsRepo.update(
    id,
    teamId,
    makeAlertUpdate(alertInput, undefined, refs).$set as alertsRepo.AlertFields,
  );
  // Editing an alert also completes "set up an alert", not just creating one.
  if (alert != null) {
    recordOnboardingTaskCompletion(userId, 'alert');
  }
  return alert;
};

export const countAlerts = async (
  teamId: ObjectId,
  filter: alertsRepo.AlertListFilters = {},
) => {
  return alertsRepo.countFiltered(teamId, filter);
};

export const getAlertById = async (
  alertId: ObjectId | string,
  teamId: ObjectId | string,
) => {
  return alertsRepo.findById(alertId, teamId);
};

export const silenceAlert = async (
  alertId: ObjectId | string,
  teamId: ObjectId | string,
  userId: ObjectId,
  until: Date,
) => {
  return alertsRepo.update(alertId, teamId, {
    silenced: { by: userId, at: new Date(), until },
  });
};

export const unsilenceAlert = async (
  alertId: ObjectId | string,
  teamId: ObjectId | string,
) => {
  return alertsRepo.update(alertId, teamId, { silenced: undefined });
};

export const getTeamDashboardAlertsByDashboardAndTile = async (
  teamId: ObjectId,
) => {
  const alerts = alertsRepo
    .list(teamId)
    .filter(a => a.source === AlertSource.TILE);
  return groupBy(alerts, a => `${a.dashboard?.toString()}:${a.tileId}`);
};

export const getDashboardAlertsByTile = async (
  teamId: ObjectId,
  dashboardId: ObjectId | string,
) => {
  const rawDashboardId = String(dashboardId);
  if (!isId(rawDashboardId)) {
    return {};
  }
  const normalizedDashboardId = normalizeId(rawDashboardId);
  const alerts = alertsRepo
    .list(teamId)
    .filter(
      a =>
        a.source === AlertSource.TILE && a.dashboard === normalizedDashboardId,
    );
  return groupBy(alerts, 'tileId');
};

export const createOrUpdateDashboardAlerts = async (
  dashboard: Pick<IDashboard, '_id' | 'name' | 'tags' | 'tiles'>,
  teamId: ObjectId,
  alertsByTile: Record<string, AlertInput>,
  userId?: ObjectId,
) => {
  const dashboardId = dashboard._id;
  const result = await Promise.all(
    Object.entries(alertsByTile).map(async ([tileId, alert]) => {
      const alertInput = {
        ...alert,
        source: AlertSource.TILE,
        dashboardId: dashboardId.toString(),
        tileId,
      };
      const oldAlert = alertsRepo.findTileAlert(teamId, dashboardId, tileId);
      const alertUpdate =
        oldAlert && oldAlert.createdBy
          ? makeAlertUpdate(alertInput, undefined, { dashboard })
          : makeAlertUpdate(alertInput, userId, { dashboard });

      return alertsRepo.upsertTileAlert(
        teamId,
        dashboardId,
        tileId,
        alertUpdate.$set as alertsRepo.AlertFields,
      );
    }),
  );

  // Tile alerts never hit the /alerts router, so record here.
  if (result.length > 0) {
    recordOnboardingTaskCompletion(userId, 'alert');
  }

  return result;
};

export const deleteDashboardAlerts = async (
  dashboardId: ObjectId | string,
  teamId: ObjectId,
  tileIds?: string[],
) => {
  return {
    deletedCount: alertsRepo.removeByDashboard(dashboardId, teamId, tileIds),
  };
};

export const deleteSavedSearchAlerts = async (
  savedSearchId: string,
  teamId: string,
) => {
  return {
    deletedCount: alertsRepo.removeBySavedSearch(savedSearchId, teamId),
  };
};

export function withDisplayRefs(alert: alertsRepo.AlertDoc) {
  const plain = alert;
  const team = String(alert.team);
  const savedSearch =
    alert.savedSearch == null
      ? null
      : (savedSearchesRepo
          .findManyByIds([String(alert.savedSearch)])
          .find(search => search.team === team) ?? alert.savedSearch);
  const dashboard =
    alert.dashboard == null
      ? null
      : (dashboardsRepo.findById(String(alert.dashboard), team) ??
        alert.dashboard);
  // sqlite-port: Mongoose populate for SavedSearch and Dashboard is an explicit
  // lookup of the SQLite parent rows.
  return { ...plain, savedSearch, dashboard };
}

/** Populate (and project) the search or dashboard reference of an alert document */
export const populateAlertDisplayRefs = async (
  alert: NonNullable<Awaited<ReturnType<typeof getAlertById>>>,
) => withDisplayRefs(alert);

/** Get alerts, with a populated (and projected) search or dashboard reference */
export const getAlertsWithDisplayRefs = async (
  teamId: ObjectId,
  { limit, offset }: { limit: number; offset: number },
  filter: alertsRepo.AlertListFilters = {},
) => {
  const alerts = alertsRepo.listFiltered(teamId, filter, { limit, offset });
  return alerts.map(withDisplayRefs);
};

/** Get alert, with a populated (and projected) search or dashboard reference */
export const getAlertWithDisplayRefs = async (
  alertId: ObjectId | string,
  teamId: ObjectId | string,
) => {
  const alert = alertsRepo.findById(alertId, teamId);
  return alert ? withDisplayRefs(alert) : null;
};

/** Represents the documents populated and projected by ALERT_PAGE_POPULATE */
export type AlertPageRefs = {
  // `_id` is not in the select below but Mongo returns it anyway
  savedSearch: Pick<ISavedSearch, '_id' | 'name' | 'tags'> | null;
  dashboard:
    | (Pick<IDashboard, '_id' | 'name' | 'provisioned' | 'tags'> & {
        tiles: { id: string; config?: { name?: string } }[];
      })
    | null;
  createdBy?: Pick<IUser, 'email' | 'name'>;
  silenced?: IAlert['silenced'] & {
    by: Pick<IUser, 'email'>;
  };
};

/**
 * Projections for the internal alerts surfaces (the alerts page and the alert
 * detail endpoint), kept to what the response actually renders.
 */
export const getAlertEnhanced = async (
  alertId: ObjectId | string,
  teamId: ObjectId,
) => {
  const alert = alertsRepo.findById(alertId, teamId);
  if (!alert) return null;
  const plain = hydrateUsers(
    [withDisplayRefs(alert)],
    ['createdBy', 'silenced.by'],
  )[0];
  return plain as typeof alert & AlertPageRefs;
};

export const deleteAlert = async (id: string, teamId: ObjectId) => {
  return { deletedCount: Number(alertsRepo.remove(id, teamId)) };
};

export const setAlertSilenced = (
  id: string,
  teamId: ObjectId,
  silenced?: IAlert['silenced'],
) => alertsRepo.update(id, teamId, { silenced });
