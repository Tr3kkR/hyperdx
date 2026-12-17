import { MAX_ALERT_DISPLAY_NAME_LENGTH } from '@hyperdx/common-utils/dist/types';
import { z } from 'zod/v3';

import { type AlertPageRefs, withDisplayRefs } from '@/controllers/alerts';
import * as alertsRepo from '@/db/repos/alerts';
import { hydrateUsers } from '@/db/repos/users';
import { AlertSource, AlertState } from '@/models/alert';
import type { ObjectId } from '@/models/ids';
import { decodeCursor, encodeCursor } from '@/utils/pagination';
import { objectIdSchema, stringListQueryParam, tagsSchema } from '@/utils/zod';

const MAX_PAGE_LIMIT = 500;

/** States an alert document can hold; ERROR only appears on history records. */
const ALERT_FILTER_STATES = [
  AlertState.ALERT,
  AlertState.DISABLED,
  AlertState.INSUFFICIENT_DATA,
  AlertState.OK,
  AlertState.PENDING,
] as const;

/** The page cursor's payload: the sort key of the last item on the page. */
const alertsPageCursorSchema = z.object({
  n: z.string().nullable(),
  id: objectIdSchema,
});

/** Filter parameters shared by the internal alerts page and the v2 list endpoint. */
export const alertsFilterShape = {
  /** A list of tags to filter alerts by. Returns alerts that have any of the specified tags */
  tag: stringListQueryParam.pipe(tagsSchema).optional(),
  /** A list of alert sources to filter by. Returns alerts that match any of the specified sources */
  source: stringListQueryParam
    .pipe(
      z
        .array(z.nativeEnum(AlertSource))
        .optional()
        .transform(v => v && [...new Set(v)]),
    )
    .optional(),
  /** A list of alert states to filter by. Returns alerts that match any of the specified states */
  state: stringListQueryParam
    .pipe(
      z
        .array(z.enum(ALERT_FILTER_STATES))
        .optional()
        .transform(v => v && [...new Set(v)]),
    )
    .optional(),
  /** A search string to filter alerts by their display name. Substring, case-insensitive match */
  search: z.string().trim().max(MAX_ALERT_DISPLAY_NAME_LENGTH).optional(),
};

export type AlertsFilterParams = z.infer<z.ZodObject<typeof alertsFilterShape>>;

/** Query parameters schema for the list alerts endpoint. */
export const alertsPageQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).optional(),
    cursor: z.string().optional(),
    createdBy: objectIdSchema.optional(),
    ...alertsFilterShape,
  })
  .superRefine((query, ctx) => {
    if (query.cursor == null) return;
    if (query.limit == null) {
      ctx.addIssue({
        code: 'custom',
        path: ['cursor'],
        message: 'cursor requires limit',
      });
    }
    if (decodeCursor(query.cursor, alertsPageCursorSchema) == null) {
      ctx.addIssue({
        code: 'custom',
        path: ['cursor'],
        message: 'invalid cursor',
      });
    }
  });

export type AlertsPageParams = z.infer<typeof alertsPageQuerySchema>;

/** Repository filters for the shared filter parameters. */
export function buildAlertsFilter(
  params: AlertsFilterParams,
): alertsRepo.AlertListFilters {
  return {
    tags: params.tag,
    states: params.state,
    sources: params.source,
    search: params.search,
  };
}

export async function getAlertsPage(
  teamId: ObjectId,
  params: AlertsPageParams,
) {
  const cursor = params.cursor
    ? decodeCursor(params.cursor, alertsPageCursorSchema)
    : null;
  // sqlite-port: Mongo $or keyset filter and {_id:1} tie-breaker. SQLite's
  // default byte-wise ordering is used for mixed-case display names.
  const docs = alertsRepo.page(teamId, {
    ...buildAlertsFilter(params),
    createdBy: params.createdBy,
    cursor: cursor ? { name: cursor.n, id: cursor.id } : undefined,
    limit: params.limit == null ? undefined : params.limit + 1,
  });
  const hasMore = params.limit != null && docs.length > params.limit;
  const data = (hasMore ? docs.slice(0, params.limit) : docs).map(
    doc =>
      hydrateUsers(
        [withDisplayRefs(doc)],
        ['createdBy', 'silenced.by'],
      )[0] as typeof doc & AlertPageRefs,
  );
  const last = data.at(-1);
  const nextCursor =
    hasMore && last != null
      ? encodeCursor({ n: last.displayName ?? null, id: last._id.toString() })
      : undefined;
  return { data, hasMore, nextCursor };
}
