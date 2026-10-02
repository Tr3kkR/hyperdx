import type { OnboardingTaskId } from '@hyperdx/common-utils/dist/types';
import { isPersistableUserId as isPersistableUserIdHex } from '@hyperdx/common-utils/dist/types';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';

import { withTransaction } from '@/db';
import * as users from '@/db/repos/users';
import type { ObjectId } from '@/models';
import Alert from '@/models/alert';
import logger from '@/utils/logger';

export const ORG_API_KEY_PREFIX = 'hdx_org_';

export function hashOrgApiKey(key: string) {
  return crypto.createHash('sha256').update(key).digest('hex');
}

export function findUserByAccessKey(accessKey: string, now = new Date()) {
  // Org keys are stored hashed; only the prefixed plaintext reaches a service
  // account, so presenting the stored hash itself never authenticates.
  if (accessKey.startsWith(ORG_API_KEY_PREFIX)) {
    return users.findActiveOrgApiKeyByHash(hashOrgApiKey(accessKey), now);
  }
  return users.findByAccessKey(accessKey);
}

/**
 * Rotates a user's personal access key, immediately revoking the previous one.
 *
 * There is exactly one key per user and no grace period: findUserByAccessKey
 * above is hit uncached on every bearer request (see validateUserAccessKey), so
 * requests presenting the old key start 401ing the instant this returns.
 */
export function rotateUserAccessKey(userId: string | ObjectId) {
  return users.update(String(userId), { accessKey: uuidv4() });
}

export function findUserById(id: string) {
  return users.findById(id);
}

export function createVirtualUser({
  name,
  accessKey,
  teamId,
  ...fields
}: {
  name: string;
  accessKey?: string;
  teamId: string | ObjectId;
  email: string;
  expiresAt?: Date | null;
  createdBy?: string | ObjectId;
}) {
  return users.create({
    ...fields,
    name,
    team: String(teamId),
    isVirtual: true,
    accessKey,
    createdBy: fields.createdBy == null ? undefined : String(fields.createdBy),
  });
}

export function findUserByEmail(email: string) {
  // Case-insensitive email search - lowercase the email since User model stores emails in lowercase
  return users.findByEmail(email);
}

export function findUsersByTeam(team: string | ObjectId) {
  return users.listByTeam(String(team));
}

// Type-guard wrapper over the shared 24-hex check; rejects the synthetic
// `_local_user_` id injected in IS_LOCAL_APP_MODE (see isPersistableUserIdHex).
function isPersistableUserId(
  userId: string | ObjectId | undefined | null,
): userId is string | ObjectId {
  return userId != null && isPersistableUserIdHex(String(userId));
}

// Returns null for a non-persistable user so the route reports unchanged
// default state rather than a write that silently matched nothing.
export function completeOnboardingTask(
  userId: string | ObjectId,
  taskId: OnboardingTaskId,
) {
  if (!isPersistableUserId(userId)) {
    return null;
  }
  // sqlite-port: $addToSet is a transactional read-modify-write in the user repository.
  return users.addCompletedOnboardingTask(String(userId), taskId);
}

export function setOnboardingDismissed(
  userId: string | ObjectId,
  isDismissed: boolean,
) {
  if (!isPersistableUserId(userId)) {
    return null;
  }
  return users.setOnboardingDismissed(String(userId), isDismissed);
}

// Fire-and-forget recording from an unrelated write path (alert/dashboard save,
// MCP tool call): must never fail or delay the triggering operation, so errors
// are swallowed. The $ne skips the write once already recorded — these fire on
// every save / tool call, so it avoids write amplification on hot paths.
export function recordOnboardingTaskCompletion(
  userId: string | ObjectId | undefined | null,
  taskId: OnboardingTaskId,
) {
  if (!isPersistableUserId(userId)) {
    return;
  }
  try {
    users.addCompletedOnboardingTask(String(userId), taskId);
  } catch (err) {
    logger.warn(
      { error: err, userId: userId.toString(), taskId },
      'Failed to record onboarding task completion',
    );
  }
}

/**
 * Never removes the last person, so someone can always sign in to revoke the
 * team's org API keys. The check and the delete share one SQLite transaction,
 * so two concurrent removals cannot both pass the check.
 */
export async function deleteTeamMember(
  teamId: string | ObjectId,
  userIdToDelete: string,
  userIdRequestingDelete: string | ObjectId,
): Promise<'deleted' | 'not_found' | 'last_member'> {
  const result = withTransaction(() => {
    const target = users.findById(userIdToDelete);
    if (
      target == null ||
      target.isVirtual ||
      target.team !== String(teamId).toLowerCase()
    ) {
      return 'not_found' as const;
    }
    if (users.countPeopleInTeam(String(teamId)) <= 1) {
      return 'last_member' as const;
    }
    users.deleteById(userIdToDelete, String(teamId));
    return 'deleted' as const;
  });
  if (result !== 'deleted') {
    return result;
  }
  // sqlite-port: alerts are still in Mongo, so this runs after the delete commits.
  await Alert.updateMany(
    { createdBy: new mongoose.Types.ObjectId(userIdToDelete), team: teamId },
    {
      $set: {
        createdBy: new mongoose.Types.ObjectId(String(userIdRequestingDelete)),
      },
    },
  );
  return 'deleted';
}
