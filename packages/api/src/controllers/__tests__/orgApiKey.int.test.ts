import { CreateOrgApiKeyRequestSchema } from '@hyperdx/common-utils/dist/types';
import { ObjectId } from 'bson';

import {
  createOrgApiKey,
  formatOrgApiKey,
  listOrgApiKeys,
  revokeOrgApiKey,
  touchOrgApiKeyLastUsed,
  updateOrgApiKeyDescription,
} from '@/controllers/orgApiKey';
import { createTeam } from '@/controllers/team';
import {
  createVirtualUser,
  deleteTeamMember,
  findUserByAccessKey,
  findUsersByTeam,
  hashOrgApiKey,
} from '@/controllers/user';
import * as users from '@/db/repos/users';
import { clearDBCollections, closeDB, connectDB } from '@/fixtures';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('orgApiKey controller', () => {
  const creator = new ObjectId().toHexString();

  beforeAll(async () => {
    await connectDB();
  });

  afterEach(async () => {
    await clearDBCollections();
  });

  afterAll(async () => {
    await closeDB();
  });

  const create = async (
    teamId: string,
    expiry: '30d' | '1y' | 'never' = '30d',
  ) =>
    createOrgApiKey(teamId, creator, {
      description: 'terraform',
      expiry,
    });

  it('returns a prefixed key once and stores only its hash', async () => {
    const team = await createTeam({ name: 'A' });
    const { doc, key } = await create(team._id);

    expect(key).toMatch(/^hdx_org_[A-Za-z0-9_-]{43}$/);
    const stored = users.findById(doc._id);
    expect(stored?.accessKey).toBe(hashOrgApiKey(key));
    expect(Object.values(stored ?? {})).not.toContain(key);
  });

  it.each([
    ['30d', 30 * DAY_MS],
    ['1y', 365 * DAY_MS],
  ] as const)('sets expiresAt for %s', async (expiry, offset) => {
    const team = await createTeam({ name: 'A' });
    const before = Date.now();
    const { doc } = await create(team._id, expiry);
    const expiresAt = doc.expiresAt?.getTime() ?? 0;
    expect(Math.abs(expiresAt - (before + offset))).toBeLessThan(1000);
  });

  it('stores null expiresAt for never', async () => {
    const team = await createTeam({ name: 'A' });
    const { doc } = await create(team._id, 'never');
    expect(doc.expiresAt).toBeUndefined();
  });

  it('finds active keys and rejects expired, unknown, and non-org keys', async () => {
    const team = await createTeam({ name: 'A' });
    const { doc, key } = await create(team._id);

    expect((await findUserByAccessKey(key))?._id).toEqual(doc._id);
    expect(
      await findUserByAccessKey(key, doc.expiresAt ?? new Date(0)),
    ).toBeNull();
    expect(await findUserByAccessKey(`hdx_org_${'x'.repeat(43)}`)).toBeNull();
    expect(
      await findUserByAccessKey('4b9e3c1a-7f2d-4e8b-9a6c-1d2e3f4a5b6c'),
    ).toBeNull();
    // The stored hash is not a credential.
    expect(await findUserByAccessKey(hashOrgApiKey(key))).toBeNull();
  });

  it('scopes list and delete to the team', async () => {
    const teamA = await createTeam({ name: 'A' });
    // OSS allows a single team, so team B only needs to be a distinct id.
    const teamB = new ObjectId().toHexString();
    const { doc } = await create(teamA._id);

    expect(await listOrgApiKeys(teamB)).toHaveLength(0);
    expect(await revokeOrgApiKey(teamB, doc._id)).toBeNull();
    expect(await listOrgApiKeys(teamA._id)).toHaveLength(1);
  });

  it('leaves virtual users that are not org keys alone', async () => {
    const team = await createTeam({ name: 'A' });
    const other = await createVirtualUser({
      teamId: team._id,
      name: 'actor',
      email: 'actor@example.com',
    });

    expect(await listOrgApiKeys(team._id)).toHaveLength(0);
    expect(await revokeOrgApiKey(team._id, other._id)).toBeNull();
  });

  it('writes lastUsedAt at most once per 5 minutes', async () => {
    const team = await createTeam({ name: 'A' });
    const { doc } = await create(team._id);
    const t0 = new Date();

    const lastUsed = async () => {
      return users.findById(doc._id)?.lastUsedAt?.getTime();
    };

    touchOrgApiKeyLastUsed(doc, t0);
    expect(await lastUsed()).toBe(t0.getTime());

    const fresh = users.findById(doc._id)!;
    touchOrgApiKeyLastUsed(fresh, new Date(t0.getTime() + 60_000));
    expect(await lastUsed()).toBe(t0.getTime());

    // A request holding a stale copy passes the in-memory check, so only the
    // conditional filter stops it overwriting a recent write.
    touchOrgApiKeyLastUsed(
      { _id: doc._id, lastUsedAt: undefined },
      new Date(t0.getTime() + 60_000),
    );
    expect(await lastUsed()).toBe(t0.getTime());

    const t6 = new Date(t0.getTime() + 6 * 60_000);
    touchOrgApiKeyLastUsed(fresh, t6);
    expect(await lastUsed()).toBe(t6.getTime());
  });

  describe('allowed surfaces', () => {
    it('stores and returns the restricted surfaces', async () => {
      const team = await createTeam({ name: 'A' });
      const { doc } = await createOrgApiKey(team._id, creator, {
        description: 'mcp only',
        expiry: '30d',
        allowedSurfaces: ['mcp'],
      });

      expect(doc.allowedSurfaces).toEqual(['mcp']);
      expect(users.findById(doc._id)?.allowedSurfaces).toEqual(['mcp']);
      expect(formatOrgApiKey(doc).allowedSurfaces).toEqual(['mcp']);
    });

    it('returns null for an unrestricted key', async () => {
      const team = await createTeam({ name: 'A' });
      const { doc } = await create(team._id);

      expect(doc.allowedSurfaces).toBeUndefined();
      expect(formatOrgApiKey(doc).allowedSurfaces).toBeNull();
    });

    it('returns a stored empty list instead of treating it as unrestricted', async () => {
      const team = await createTeam({ name: 'A' });
      const { doc } = await create(team._id);
      users.update(doc._id, { allowedSurfaces: [] });

      const stored = users.findById(doc._id);
      expect(formatOrgApiKey(stored!).allowedSurfaces).toEqual([]);
    });

    it('rejects an empty list on create', () => {
      const base = { description: 'terraform', expiry: '30d' };
      expect(
        CreateOrgApiKeyRequestSchema.safeParse({
          ...base,
          allowedSurfaces: [],
        }).success,
      ).toBe(false);
      expect(
        CreateOrgApiKeyRequestSchema.safeParse({
          ...base,
          allowedSurfaces: ['mcp'],
        }).success,
      ).toBe(true);
      expect(CreateOrgApiKeyRequestSchema.safeParse(base).success).toBe(true);
    });
  });

  describe('service accounts', () => {
    it('creates a service account user for each key', async () => {
      const team = await createTeam({ name: 'A' });
      const { doc } = await create(team._id);
      const account = users.findById(doc._id);

      expect(account).toMatchObject({
        isVirtual: true,
        name: 'terraform',
      });
      expect(account?.team).toEqual(team._id);
      expect(account?.email).toMatch(
        /^sa-[0-9a-f]{24}@service-accounts\.hyperdx\.invalid$/,
      );
    });

    it('keeps service accounts out of members', async () => {
      const team = await createTeam({ name: 'A' });
      await create(team._id);
      expect(await findUsersByTeam(team._id)).toHaveLength(0);
    });

    it('renames the service account with the key', async () => {
      const team = await createTeam({ name: 'A' });
      const { doc } = await create(team._id);
      await updateOrgApiKeyDescription(team._id, doc._id, 'ci');
      expect(users.findById(doc._id)?.name).toBe('ci');
    });

    it('keeps the service account when the key is revoked', async () => {
      const team = await createTeam({ name: 'A' });
      const { doc, key } = await create(team._id);
      await revokeOrgApiKey(team._id, doc._id);
      expect(await findUserByAccessKey(key)).toBeNull();
      expect(await listOrgApiKeys(team._id)).toHaveLength(0);
      expect(users.findById(doc._id)).not.toBeNull();
    });
  });

  describe('member removal by a service account', () => {
    const setupTeam = async (people: number) => {
      const team = await createTeam({ name: 'A' });
      const { doc } = await create(team._id);
      const members = Array.from({ length: people }, (_, i) =>
        users.create({ email: `p${i}@example.com`, team: team._id }),
      );
      return { team, serviceAccount: doc._id, members };
    };

    it('refuses the last person without deleting them', async () => {
      const { team, serviceAccount, members } = await setupTeam(1);

      const result = await deleteTeamMember(
        team._id,
        members[0]._id,
        serviceAccount,
      );
      expect(result).toBe('last_member');
      expect(users.findById(members[0]._id)).not.toBeNull();
    });

    it('removes a member while another person remains', async () => {
      const { team, serviceAccount, members } = await setupTeam(2);

      const result = await deleteTeamMember(
        team._id,
        members[0]._id,
        serviceAccount,
      );
      expect(result).toBe('deleted');
      expect(users.findById(members[0]._id)).toBeNull();
    });

    it('does not remove a service account as a member', async () => {
      const { team, serviceAccount } = await setupTeam(2);

      const result = await deleteTeamMember(
        team._id,
        serviceAccount,
        serviceAccount,
      );
      expect(result).toBe('not_found');
      expect(users.findById(serviceAccount)).not.toBeNull();
    });
  });
});
