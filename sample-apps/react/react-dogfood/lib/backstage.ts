export type BackstageAccess = {
  /** `undefined` until the call is loaded. */
  backstageEnabled: boolean | undefined;
  isLive: boolean;
  canJoinBackstage: boolean;
  startsAt?: Date;
  joinAheadTimeSeconds?: number;
};

/**
 * Whether the backend would reject a join because the livestream hasn't started
 * and the user isn't allowed in the backstage.
 */
export const isBackstageClosed = (
  {
    backstageEnabled,
    isLive,
    canJoinBackstage,
    startsAt,
    joinAheadTimeSeconds = 0,
  }: BackstageAccess,
  now: number,
): boolean => {
  if (!backstageEnabled || isLive || canJoinBackstage) return false;
  if (!startsAt) return true;
  return now < startsAt.getTime() - joinAheadTimeSeconds * 1000;
};
