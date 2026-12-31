import type { ComponentProps } from 'react';
import { forwardRef, Fragment, useEffect, useState } from 'react';
import type {
  PermissionRequestEvent,
  UserResponse,
} from '@stream-io/video-client';
import { OwnCapability } from '@stream-io/video-client';
import {
  useCall,
  useHasPermissions,
  useLocalParticipant,
} from '@stream-io/video-react-bindings';
import type { StreamTFunction } from '../../i18n';
import { useI18n } from '../../i18n';

import { Button } from '../Button';
import { useFloatingUIPreset } from '../../hooks';

const byNameOrId = (a: UserResponse, b: UserResponse) => {
  if (a.name && b.name && a.name < b.name) return -1;
  if (a.name && b.name && a.name > b.name) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
};

type HandleUpdatePermission = (
  request: PermissionRequestEvent,
  type: 'grant' | 'revoke' | 'dismiss',
) => () => Promise<void>;

export const PermissionRequests = () => {
  const call = useCall();
  const localParticipant = useLocalParticipant();
  const [expanded, setExpanded] = useState(false);
  const [permissionRequests, setPermissionRequests] = useState<
    PermissionRequestEvent[]
  >([]);
  const canUpdateCallPermissions = useHasPermissions(
    OwnCapability.UPDATE_CALL_PERMISSIONS,
  );

  const localUserId = localParticipant?.userId;
  useEffect(() => {
    if (!call || !canUpdateCallPermissions) return;
    return call.on('call.permission_request', (event) => {
      if (event.user.id !== localUserId) {
        // one entry per permission, so that each can be answered on its own
        const added = event.permissions.map((permission) => ({
          ...event,
          permissions: [permission],
        }));
        setPermissionRequests((requests) =>
          [...requests, ...added].sort((a, b) => byNameOrId(a.user, b.user)),
        );
      }
    });
  }, [call, canUpdateCallPermissions, localUserId]);

  const handleUpdatePermission: HandleUpdatePermission = (request, type) => {
    return async () => {
      const { user, permissions } = request;
      switch (type) {
        case 'grant':
          await call?.grantPermissions(user.id, permissions);
          break;
        case 'revoke':
          await call?.revokePermissions(user.id, permissions);
          break;
        default:
          break;
      }
      setPermissionRequests((requests) =>
        requests.filter((r) => r !== request),
      );
    };
  };

  const { refs, x, y, strategy } = useFloatingUIPreset({
    placement: 'bottom',
    strategy: 'absolute',
  });

  // don't render anything if there are no permission requests
  if (permissionRequests.length === 0) return null;

  return (
    <div className="str-video__permission-requests" ref={refs.setReference}>
      <div className="str-video__permission-requests__notification">
        <span className="str-video__permission-requests__notification__message">
          {permissionRequests.length} pending permission requests
        </span>
        <Button
          variant="secondary"
          appearance="outline"
          size="sm"
          className="str-video__permission-request__button"
          onClick={() => {
            setExpanded((e) => !e);
          }}
        >
          {expanded ? 'Hide requests' : 'Show requests'}
        </Button>
      </div>
      {expanded && (
        <PermissionRequestList
          ref={refs.setFloating}
          style={{
            position: strategy,
            top: y ?? 0,
            left: x ?? 0,
            overflowY: 'auto',
          }}
          permissionRequests={permissionRequests}
          handleUpdatePermission={handleUpdatePermission}
        />
      )}
    </div>
  );
};

export type PermissionRequestListProps = ComponentProps<'div'> & {
  permissionRequests: PermissionRequestEvent[];
  handleUpdatePermission: HandleUpdatePermission;
};

export const PermissionRequestList = forwardRef<
  HTMLDivElement,
  PermissionRequestListProps
>(function PermissionRequestListRender(props, ref) {
  const { permissionRequests, handleUpdatePermission, ...rest } = props;

  const { t } = useI18n();

  return (
    <div className="str-video__permission-requests-list" ref={ref} {...rest}>
      {permissionRequests.map((request, reqIndex) => {
        const { user, permissions } = request;
        return (
          <Fragment key={`${user.id}/${reqIndex}`}>
            {permissions.map((permission) => (
              <div className="str-video__permission-request" key={permission}>
                <div className="str-video__permission-request__message">
                  {messageForPermission(user.name || user.id, permission, t)}
                </div>
                <Button
                  variant="primary"
                  appearance="solid"
                  size="sm"
                  className="str-video__permission-request__button str-video__permission-request__button--allow"
                  onClick={handleUpdatePermission(request, 'grant')}
                >
                  {t('common.allow.label', 'Allow')}
                </Button>
                <Button
                  variant="secondary"
                  appearance="outline"
                  size="sm"
                  className="str-video__permission-request__button str-video__permission-request__button--reject"
                  onClick={handleUpdatePermission(request, 'revoke')}
                >
                  {t('common.revoke.label', 'Revoke')}
                </Button>
                <Button
                  variant="secondary"
                  appearance="outline"
                  size="sm"
                  className="str-video__permission-request__button str-video__permission-request__button--reject"
                  onClick={handleUpdatePermission(request, 'dismiss')}
                >
                  {t('common.dismiss.label', 'Dismiss')}
                </Button>
              </div>
            ))}
          </Fragment>
        );
      })}
    </div>
  );
});

const messageForPermission = (
  userName: string,
  permission: string,
  t: StreamTFunction,
) => {
  switch (permission) {
    case OwnCapability.SEND_AUDIO:
      return t(
        'permissions.requestingToSpeak.text',
        '{{ userName }} is requesting to speak',
        { userName },
      );
    case OwnCapability.SEND_VIDEO:
      return t(
        'permissions.requestingCamera.text',
        '{{ userName }} is requesting to share their camera',
        {
          userName,
        },
      );
    case OwnCapability.SCREENSHARE:
      return t(
        'permissions.requestingScreenShare.text',
        '{{ userName }} is requesting to present their screen',
        {
          userName,
        },
      );
    default:
      return t(
        'permissions.requestingPermission.text',
        '{{ userName }} is requesting permission: {{ permission }}',
        {
          userName,
          permission,
        },
      );
  }
};
