import type {
  CreateOrgApiKeyRequest,
  OrgApiKeyApiResponse,
  OrgApiKeyExpiry,
} from '@hyperdx/common-utils/dist/types';
import opentelemetry from '@opentelemetry/api';
import crypto from 'crypto';

import {
  createVirtualUser,
  hashOrgApiKey,
  ORG_API_KEY_PREFIX,
} from '@/controllers/user';
import type { UserDoc } from '@/db/repos/users';
import * as users from '@/db/repos/users';
import type { ObjectId } from '@/models/ids';
import { getCounter } from '@/utils/instrumentation';
import logger from '@/utils/logger';

const DAY_MS = 24 * 60 * 60 * 1000;
const LAST_USED_WRITE_INTERVAL_MS = 5 * 60 * 1000;

const lastUsedWriteFailures = getCounter(
  'hyperdx.org_api_key.last_used_write_failures',
  { description: 'Failed writes of an org API key last-used time.' },
);

function expiresAtFor(expiry: OrgApiKeyExpiry, now: number): Date | null {
  switch (expiry) {
    case '30d':
      return new Date(now + 30 * DAY_MS);
    case '1y':
      return new Date(now + 365 * DAY_MS);
    case 'never':
      return null;
  }
}

export async function createOrgApiKey(
  teamId: string | ObjectId,
  createdBy: string | ObjectId,
  { description, expiry, allowedSurfaces }: CreateOrgApiKeyRequest,
) {
  const key = `${ORG_API_KEY_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  // `.invalid` is reserved, so the email can never reach a real inbox.
  const doc = await createVirtualUser({
    teamId,
    name: description,
    email: `sa-${crypto.randomBytes(12).toString('hex')}@service-accounts.hyperdx.invalid`,
    accessKey: hashOrgApiKey(key),
    expiresAt: expiresAtFor(expiry, Date.now()),
    createdBy,
    allowedSurfaces,
  });
  return { doc: withCreator(doc), key };
}

type OrgApiKeyCreator = Pick<UserDoc, '_id' | 'name' | 'email'>;
type OrgApiKeyDoc = Omit<UserDoc, 'createdBy'> & {
  createdBy?: OrgApiKeyCreator | string | null;
};

function withCreator(doc: UserDoc): OrgApiKeyDoc {
  const creator = doc.createdBy ? users.findById(doc.createdBy) : null;
  return {
    ...doc,
    createdBy: creator
      ? { _id: creator._id, name: creator.name, email: creator.email }
      : null,
  };
}

export function listOrgApiKeys(teamId: string | ObjectId) {
  return users.listActiveOrgApiKeys(String(teamId)).map(withCreator);
}

export function updateOrgApiKeyDescription(
  teamId: string | ObjectId,
  id: string,
  description: string,
) {
  const doc = users.renameActiveOrgApiKey(String(teamId), id, description);
  return doc && withCreator(doc);
}

export function revokeOrgApiKey(teamId: string | ObjectId, id: string) {
  return users.revokeActiveOrgApiKey(String(teamId), id) ? true : null;
}

// Auth never fails because of this write. Writes at most every
// LAST_USED_WRITE_INTERVAL_MS so busy keys don't contend for the writer lock.
export function touchOrgApiKeyLastUsed(
  doc: Pick<UserDoc, '_id' | 'lastUsedAt'>,
  now = new Date(),
) {
  const staleBefore = new Date(now.getTime() - LAST_USED_WRITE_INTERVAL_MS);
  if (doc.lastUsedAt != null && doc.lastUsedAt > staleBefore) {
    return;
  }
  try {
    users.touchLastUsed(doc._id, now, staleBefore);
  } catch (err) {
    lastUsedWriteFailures.add(1);
    opentelemetry.trace
      .getActiveSpan()
      ?.recordException(err instanceof Error ? err : new Error(String(err)));
    logger.warn(
      { error: err, orgApiKeyId: doc._id },
      'Failed to record org API key last use',
    );
  }
}

export function formatOrgApiKey(doc: OrgApiKeyDoc): OrgApiKeyApiResponse {
  const creator =
    doc.createdBy != null && typeof doc.createdBy === 'object'
      ? doc.createdBy
      : null;
  return {
    id: doc._id,
    description: doc.name ?? '',
    createdAt: doc.createdAt.toISOString(),
    expiresAt: doc.expiresAt?.toISOString() ?? null,
    lastUsedAt: doc.lastUsedAt?.toISOString() ?? null,
    // null distinguishes unrestricted from a stored empty list, which denies
    // every surface.
    allowedSurfaces: doc.allowedSurfaces ? [...doc.allowedSurfaces] : null,
    createdBy: creator
      ? {
          id: creator._id,
          name: creator.name,
          email: creator.email,
        }
      : null,
  };
}
