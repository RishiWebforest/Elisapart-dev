// Who did it: every audited change names its actor. Automatic actions are the System actor (PLAT-66).
export const SYSTEM_USER_ID = '00000000-0000-7000-8000-000000000001';

export type ActorType = 'USER' | 'SYSTEM' | 'INTERFACE' | 'EXTERNAL_USER' | 'SUPPORT';

export interface Actor {
  type: ActorType;
  /** null only for an interface that has no account. */
  userId: string | null;
  /** The name as shown in histories, kept as it was at the time. */
  label: string;
  /** Set when a substitute or delegate acts for someone (from step 3). */
  actingForUserId?: string;
  supportAccessGrantId?: string;
  /** A support account's running access per unit: an entry for a unit names that unit's access. */
  supportAccessGrants?: ReadonlyMap<string, string>;
  /** e.g. `clock-pms`, for type INTERFACE. */
  interfaceKey?: string;
}

export const SYSTEM_ACTOR: Actor = { type: 'SYSTEM', userId: SYSTEM_USER_ID, label: 'System' };
