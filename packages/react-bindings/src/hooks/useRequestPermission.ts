import { useCallback, useEffect, useState } from 'react';
import { RequestPermissionRequestPermissionsEnum } from '@stream-io/video-client';
import { useCall } from '../contexts';
import { useHasPermissions } from './callStateHooks';

/**
 * Lets the local participant ask the call's host for a permission they
 * don't have yet, e.g. `send-audio` for a "raise hand" button.
 *
 * Requesting works only when the call type enables access requests for
 * that permission (`canRequestPermission`). `isAwaitingPermission` stays
 * `true` until the permission is granted.
 *
 * @param permission the permission to request.
 */
export const useRequestPermission = (
  permission: RequestPermissionRequestPermissionsEnum,
) => {
  const call = useCall();
  const hasPermission = useHasPermissions(permission);
  const [isAwaitingPermission, setIsAwaitingPermission] = useState(false); // TODO: load with possibly pending state

  useEffect(() => {
    const reset = () => setIsAwaitingPermission(false);

    if (hasPermission) reset();
  }, [hasPermission]);

  const requestPermission = useCallback(async () => {
    if (hasPermission) return true;

    const canRequestPermission =
      !!call?.permissionsContext.canRequest(permission);
    if (isAwaitingPermission || !canRequestPermission) return false;

    setIsAwaitingPermission(true);

    try {
      await call?.requestPermissions({
        permissions: [permission],
      });
    } catch (error) {
      setIsAwaitingPermission(false);
      throw new Error(`requestPermission failed: ${error}`);
    }

    return false;
  }, [call, hasPermission, isAwaitingPermission, permission]);

  return {
    requestPermission,
    hasPermission,
    canRequestPermission: !!call?.permissionsContext.canRequest(permission),
    isAwaitingPermission,
  };
};
