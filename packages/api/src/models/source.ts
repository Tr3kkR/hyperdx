import {
  LogSourceSchema,
  MetricSourceSchema,
  PromqlSourceSchema,
  SessionSourceSchema,
  TraceSourceSchema,
} from '@hyperdx/common-utils/dist/types';
import z from 'zod/v3';

import { objectIdSchema } from '@/utils/zod';

// Schema exists purely to derive ISource / ISourceInput via `typeof` below; the
// runtime value is intentionally never parsed, so no-unused-vars is a false positive here.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const ISourceSchema = z.discriminatedUnion('kind', [
  LogSourceSchema.omit({ connection: true }).extend({
    team: objectIdSchema,
    connection: objectIdSchema.or(z.string()),
  }),
  TraceSourceSchema.omit({ connection: true }).extend({
    team: objectIdSchema,
    connection: objectIdSchema.or(z.string()),
  }),
  SessionSourceSchema.omit({ connection: true }).extend({
    team: objectIdSchema,
    connection: objectIdSchema.or(z.string()),
  }),
  MetricSourceSchema.omit({ connection: true }).extend({
    team: objectIdSchema,
    connection: objectIdSchema.or(z.string()),
  }),
  PromqlSourceSchema.omit({ connection: true }).extend({
    team: objectIdSchema,
    connection: objectIdSchema.or(z.string()),
  }),
]);
export type ISource = z.infer<typeof ISourceSchema>;
export type ISourceInput = z.input<typeof ISourceSchema>;
export type SourceDocument = ISource;
