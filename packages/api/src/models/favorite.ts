import { extraFavoriteResourceTypes } from '@/extensions/favorites';

import type { ObjectId } from './ids';

export const FAVORITE_RESOURCE_TYPES: [string, ...string[]] = [
  'dashboard',
  'savedSearch',
  ...extraFavoriteResourceTypes,
];

export interface IFavorite {
  _id: ObjectId;
  user: ObjectId;
  team: ObjectId;
  resourceType: string;
  resourceId: string;
  createdAt: Date;
  updatedAt: Date;
}
