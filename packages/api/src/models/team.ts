import { type Team } from '@hyperdx/common-utils/dist/types';

import type { ObjectId } from './ids';

export interface ITeam extends Team {
  _id: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export type TeamDocument = ITeam;
