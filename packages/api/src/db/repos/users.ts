/* eslint-disable @typescript-eslint/no-unsafe-type-assertion, security/detect-object-injection -- SQLite rows and fixed hydration paths are constrained by this repository. */
import {
  type OnboardingData,
  type OnboardingTaskId,
  type OrgApiKeySurface,
} from '@hyperdx/common-utils/dist/types';
import { v4 as uuidv4 } from 'uuid';

import { getDb, withTransaction } from '@/db';
import { isId, newId, normalizeId } from '@/db/ids';
import { docToRow, rowToDoc } from '@/db/mapper';
import {
  hashPassword,
  IncorrectPasswordError,
  IncorrectUsernameError,
  verifyPassword,
} from '@/db/password';

export type UserDoc = {
  _id: string;
  accessKey: string;
  createdAt: Date;
  updatedAt: Date;
  email: string;
  name?: string;
  onboardingData: OnboardingData;
  team?: string;
  // A service account: no sign-in, not listed as a team member.
  isVirtual: boolean;
  // Set only on virtual users backing an org API key, whose accessKey holds the
  // key's SHA-256. createdBy is what marks a virtual user as one.
  expiresAt?: Date;
  lastUsedAt?: Date;
  revokedAt?: Date;
  createdBy?: string;
  // Absent (NULL in SQLite) means every surface; a list means only those surfaces.
  allowedSurfaces?: OrgApiKeySurface[];
};

const spec = {
  json: ['onboardingData', 'allowedSurfaces'],
  dates: ['createdAt', 'updatedAt', 'expiresAt', 'lastUsedAt', 'revokedAt'],
  booleans: ['isVirtual'],
} as const;
const publicColumns =
  'id,name,email,team,accessKey,onboardingData,isVirtual,expiresAt,lastUsedAt,revokedAt,createdBy,allowedSurfaces,createdAt,updatedAt';

// Virtual users with no createdBy (such as EE's role and CHC actor accounts)
// are not org keys, so they never authenticate as one or show up in key management.
const ACTIVE_ORG_API_KEY =
  'isVirtual = 1 AND createdBy IS NOT NULL AND revokedAt IS NULL';

function fromRow(row: Record<string, unknown> | undefined): UserDoc | null {
  return row ? (rowToDoc(row, spec) as UserDoc) : null;
}

export function findById(id: string): UserDoc | null {
  return fromRow(
    getDb()
      .prepare(`SELECT ${publicColumns} FROM users WHERE id = ?`)
      .get(normalizeId(id)),
  );
}

export function findByEmail(email: string): UserDoc | null {
  return fromRow(
    getDb()
      .prepare(`SELECT ${publicColumns} FROM users WHERE email = ?`)
      .get(email.toLowerCase()),
  );
}

export function findByAccessKey(accessKey: string): UserDoc | null {
  return fromRow(
    getDb()
      .prepare(
        `SELECT ${publicColumns} FROM users WHERE accessKey = ? AND isVirtual = 0`,
      )
      .get(accessKey),
  );
}

export function findActiveOrgApiKeyByHash(
  accessKeyHash: string,
  now: Date,
): UserDoc | null {
  return fromRow(
    getDb()
      .prepare(
        `SELECT ${publicColumns} FROM users
        WHERE accessKey = ? AND ${ACTIVE_ORG_API_KEY}
          AND (expiresAt IS NULL OR expiresAt > ?)`,
      )
      .get(accessKeyHash, now.getTime()),
  );
}

export function listActiveOrgApiKeys(team: string): UserDoc[] {
  return (
    getDb()
      .prepare(
        `SELECT ${publicColumns} FROM users
        WHERE team = ? AND ${ACTIVE_ORG_API_KEY} ORDER BY createdAt DESC`,
      )
      .all(normalizeId(team)) as Record<string, unknown>[]
  ).map(row => fromRow(row)!);
}

export function renameActiveOrgApiKey(
  team: string,
  id: string,
  name: string,
): UserDoc | null {
  const result = getDb()
    .prepare(
      `UPDATE users SET name = ?, updatedAt = ?
      WHERE id = ? AND team = ? AND ${ACTIVE_ORG_API_KEY}`,
    )
    .run(name, Date.now(), normalizeId(id), normalizeId(team));
  return result.changes ? findById(id) : null;
}

// Marks rather than deletes, so anything the account created keeps its author.
export function revokeActiveOrgApiKey(team: string, id: string): boolean {
  const timestamp = Date.now();
  return (
    getDb()
      .prepare(
        `UPDATE users SET revokedAt = ?, updatedAt = ?
        WHERE id = ? AND team = ? AND ${ACTIVE_ORG_API_KEY}`,
      )
      .run(timestamp, timestamp, normalizeId(id), normalizeId(team)).changes > 0
  );
}

// The condition stops concurrent requests from all writing at once.
export function touchLastUsed(id: string, now: Date, staleBefore: Date): void {
  getDb()
    .prepare(
      `UPDATE users SET lastUsedAt = ?
      WHERE id = ? AND (lastUsedAt IS NULL OR lastUsedAt < ?)`,
    )
    .run(now.getTime(), normalizeId(id), staleBefore.getTime());
}

export function listByTeam(team: string): UserDoc[] {
  return (
    getDb()
      .prepare(
        `SELECT ${publicColumns} FROM users WHERE team = ? AND isVirtual = 0 ORDER BY createdAt`,
      )
      .all(normalizeId(team)) as Record<string, unknown>[]
  ).map(row => fromRow(row)!);
}

export function countUsers(): number {
  return (
    getDb()
      .prepare('SELECT count(*) AS count FROM users WHERE isVirtual = 0')
      .get() as {
      count: number;
    }
  ).count;
}

export function countPeopleInTeam(team: string): number {
  return (
    getDb()
      .prepare(
        'SELECT count(*) AS count FROM users WHERE team = ? AND isVirtual = 0',
      )
      .get(normalizeId(team)) as { count: number }
  ).count;
}

export function create(input: {
  email: string;
  name?: string;
  team?: string;
  _id?: string;
  accessKey?: string;
  onboardingData?: OnboardingData;
  createdAt?: Date;
  updatedAt?: Date;
  hash?: string;
  salt?: string;
  isVirtual?: boolean;
  expiresAt?: Date | null;
  createdBy?: string;
  allowedSurfaces?: OrgApiKeySurface[];
}): UserDoc {
  const timestamp = new Date();
  const row = docToRow(
    {
      _id: input._id ?? newId(),
      name: input.name ?? null,
      email: input.email.toLowerCase(),
      team: input.team ? normalizeId(input.team) : null,
      accessKey: input.accessKey ?? uuidv4(),
      onboardingData: input.onboardingData ?? {
        completedTasks: [],
        isDismissed: false,
      },
      hash: input.hash ?? null,
      salt: input.salt ?? null,
      isVirtual: input.isVirtual ?? false,
      expiresAt: input.expiresAt ?? null,
      createdBy: input.createdBy ? normalizeId(input.createdBy) : null,
      allowedSurfaces: input.allowedSurfaces ?? null,
      createdAt: input.createdAt ?? timestamp,
      updatedAt: input.updatedAt ?? timestamp,
    },
    spec,
  );
  getDb()
    .prepare(
      `INSERT INTO users
    (id,name,email,team,accessKey,onboardingData,hash,salt,isVirtual,expiresAt,createdBy,allowedSurfaces,createdAt,updatedAt)
    VALUES (@id,@name,@email,@team,@accessKey,@onboardingData,@hash,@salt,@isVirtual,@expiresAt,@createdBy,@allowedSurfaces,@createdAt,@updatedAt)`,
    )
    .run(row);
  return findById(row.id as string)!;
}

export async function createWithPassword(
  input: Parameters<typeof create>[0],
  password: string,
): Promise<UserDoc> {
  const credentials = await hashPassword(password);
  return create({ ...input, ...credentials });
}

export async function authenticate(
  email: string,
  password: string,
): Promise<{ user: UserDoc | false; error?: Error }> {
  const stored = getDb()
    .prepare('SELECT id,hash,salt,isVirtual FROM users WHERE email = ?')
    .get(email.toLowerCase()) as
    | {
        id: string;
        hash: string | null;
        salt: string | null;
        isVirtual: number;
      }
    | undefined;
  // Service accounts have no password and can never sign in.
  if (!stored || stored.isVirtual)
    return { user: false, error: new IncorrectUsernameError() };
  if (!(await verifyPassword(password, stored)))
    return { user: false, error: new IncorrectPasswordError() };
  return { user: findById(stored.id)!, error: undefined };
}

const updateColumns = new Set([
  'name',
  'email',
  'team',
  'accessKey',
  'onboardingData',
  'expiresAt',
  'lastUsedAt',
  'revokedAt',
  'allowedSurfaces',
]);
export function update(id: string, changes: Partial<UserDoc>): UserDoc | null {
  return withTransaction(() => {
    const row = docToRow(changes, spec);
    const keys = Object.keys(row).filter(key => updateColumns.has(key));
    if (keys.length) {
      const columns = keys.map(key => `"${key}" = @${key}`).join(', ');
      getDb()
        .prepare(
          `UPDATE users SET ${columns}, updatedAt = @updatedAt WHERE id = @id`,
        )
        .run({
          ...row,
          id: normalizeId(id),
          updatedAt: Date.now(),
        });
    }
    return findById(id);
  });
}

export function addCompletedOnboardingTask(
  id: string,
  taskId: OnboardingTaskId,
): UserDoc | null {
  return withTransaction(() => {
    const user = findById(id);
    if (!user || user.isVirtual) return null;
    const completedTasks = [
      ...new Set([...user.onboardingData.completedTasks, taskId]),
    ];
    return update(id, {
      onboardingData: { ...user.onboardingData, completedTasks },
    });
  });
}

export function setOnboardingDismissed(
  id: string,
  isDismissed: boolean,
): UserDoc | null {
  return withTransaction(() => {
    const user = findById(id);
    if (!user) return null;
    return update(id, {
      onboardingData: { ...user.onboardingData, isDismissed },
    });
  });
}

export function deleteById(id: string, team?: string): UserDoc | null {
  return withTransaction(() => {
    const user = findById(id);
    if (!user || user.isVirtual || (team && user.team !== normalizeId(team)))
      return null;
    getDb().prepare('DELETE FROM users WHERE id = ?').run(normalizeId(id));
    return user;
  });
}

export function hydrateUsers<T extends Record<string, any>>(
  docs: T[],
  paths: string[],
): T[] {
  for (const doc of docs) {
    for (const path of paths) {
      const parts = path.split('.');
      let target: any = doc;
      for (const part of parts.slice(0, -1)) target = target?.[part];
      const key = parts.at(-1)!;
      const id = target?.[key];
      if (id != null && isId(String(id))) {
        const user = findById(String(id));
        target[key] = user
          ? { _id: user._id, email: user.email, name: user.name }
          : null;
      }
    }
  }
  return docs;
}
