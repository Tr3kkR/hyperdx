import {
  type OnboardingData,
  type OrgApiKeySurface,
} from '@hyperdx/common-utils/dist/types';

import type { ObjectId } from './ids';

export interface IUser {
  _id: ObjectId;
  accessKey: string;
  createdAt: Date;
  email: string;
  name: string;
  // Optional for docs predating this field; the `me` route defaults it.
  onboardingData?: OnboardingData;
  // A service account: no sign-in, not listed as a team member.
  isVirtual: boolean;
  // Set only on virtual users backing an org API key, whose accessKey holds the
  // key's SHA-256. createdBy is what marks a virtual user as one.
  expiresAt?: Date | null;
  lastUsedAt?: Date | null;
  revokedAt?: Date | null;
  createdBy?: ObjectId;
  // Only meaningful on an org-key virtual user (isVirtual with createdBy);
  // requireOrgKeySurface ignores it everywhere else. Absent means every
  // surface; a list means only those surfaces.
  allowedSurfaces?: OrgApiKeySurface[];
  team: ObjectId;
}

export type UserDocument = IUser;
