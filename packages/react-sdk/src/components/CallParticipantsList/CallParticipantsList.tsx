import type { Dispatch, SetStateAction } from 'react';
import { forwardRef, useCallback, useRef, useState } from 'react';
import {
  Restricted,
  useCall,
  useCallBlockedUserIds,
  useParticipants,
} from '@stream-io/video-react-bindings';
import { useI18n } from '../../i18n';
import type { StreamVideoParticipant } from '@stream-io/video-client';
import { name, OwnCapability } from '@stream-io/video-client';

import { BlockedUserListing } from './BlockedUserListing';
import { Button, IconButton } from '../Button';
import { CallParticipantListHeader } from './CallParticipantListHeader';
import { CallParticipantListing } from './CallParticipantListing';
import { EmptyParticipantSearchList } from './EmptyParticipantSearchList';
import { LoadingIndicator } from '../LoadingIndicator';
import { SearchInput, SearchResults } from '../Search';
import type { UseSearchParams } from '../Search/hooks';
import { useSearch } from '../Search/hooks';
import type { ToggleMenuButtonProps } from '../Menu';
import { GenericMenu, GenericMenuButtonItem, MenuToggle } from '../Menu';
import { normalizeString } from '../../utilities';

type CallParticipantListProps = {
  /** Click event listener function to be invoked in order to dismiss/hide the CallParticipantsList from the UI */
  onClose: () => void;
  /** Custom function to override the searching logic of active participants */
  activeUsersSearchFn?: UseSearchParams<StreamVideoParticipant>['searchFn'];
  /** Custom function to override the searching logic of blocked users */
  blockedUsersSearchFn?: UseSearchParams<string>['searchFn'];
  /** Interval in ms, during which the participant search calls will be debounced. The default value is 200ms. */
  debounceSearchInterval?: number;
};

const UserListTypes = {
  active: 'Active users',
  blocked: 'Blocked users',
} as const;

export const CallParticipantsList = ({
  onClose,
  activeUsersSearchFn,
  blockedUsersSearchFn,
  debounceSearchInterval,
}: CallParticipantListProps) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [userListType, setUserListType] =
    useState<keyof typeof UserListTypes>('active');

  const exitSearch = useCallback(() => setSearchQuery(''), []);

  return (
    <div className="str-video__participant-list">
      <CallParticipantListHeader onClose={onClose} />
      <SearchInput
        value={searchQuery}
        onChange={({ currentTarget }) => setSearchQuery(currentTarget.value)}
        exitSearch={exitSearch}
        isActive={!!searchQuery}
      />
      <CallParticipantListContentHeader
        userListType={userListType}
        setUserListType={setUserListType}
      />
      <div className="str-video__participant-list__content">
        {userListType === 'active' && (
          <ActiveUsersSearchResults
            searchQuery={searchQuery}
            activeUsersSearchFn={activeUsersSearchFn}
            debounceSearchInterval={debounceSearchInterval}
          />
        )}
        {userListType === 'blocked' && (
          <BlockedUsersSearchResults
            searchQuery={searchQuery}
            blockedUsersSearchFn={blockedUsersSearchFn}
            debounceSearchInterval={debounceSearchInterval}
          />
        )}
      </div>
    </div>
  );
};

const CallParticipantListContentHeader = ({
  userListType,
  setUserListType,
}: {
  userListType: keyof typeof UserListTypes;
  setUserListType: Dispatch<SetStateAction<keyof typeof UserListTypes>>;
}) => {
  const call = useCall();
  const { t } = useI18n();

  const muteAll = useCallback(() => {
    call?.muteAllUsers('audio');
  }, [call]);

  return (
    <div className="str-video__participant-list__content-header">
      <div className="str-video__participant-list__content-header-title">
        {userListType === 'active' && (
          <Restricted
            requiredGrants={[OwnCapability.MUTE_USERS]}
            hasPermissionsOnly
          >
            <Button
              appearance="ghost"
              size="xs"
              variant="secondary"
              onClick={muteAll}
            >
              {t('participantList.muteAll.label', 'Mute all')}
            </Button>
          </Restricted>
        )}
      </div>
      <MenuToggle placement="bottom-end" ToggleButton={ToggleButton}>
        <GenericMenu>
          {(
            Object.keys(UserListTypes) as Array<keyof typeof UserListTypes>
          ).map((lt) => (
            <GenericMenuButtonItem
              key={lt}
              aria-current={lt === userListType}
              onClick={() => setUserListType(lt)}
            >
              {UserListTypes[lt]}
            </GenericMenuButtonItem>
          ))}
        </GenericMenu>
      </MenuToggle>
    </div>
  );
};

const ActiveUsersSearchResults = ({
  searchQuery,
  activeUsersSearchFn: activeUsersSearchFnFromProps,
  debounceSearchInterval,
}: Pick<
  CallParticipantListProps,
  'activeUsersSearchFn' | 'debounceSearchInterval'
> & { searchQuery: string }) => {
  const participants = useParticipants({ sortBy: name });

  // cache: each distinct name is normalized once
  const normalizedNameCache = useRef<Map<string, string> | null>(null);

  const activeUsersSearchFn = useCallback(
    async (queryString: string) => {
      const normalizedQuery = normalizeString(queryString);
      const cache = (normalizedNameCache.current ??= new Map<string, string>());
      return participants.filter((p) => {
        let normalizedName = cache.get(p.name);
        if (normalizedName === undefined) {
          normalizedName = normalizeString(p.name);
          cache.set(p.name, normalizedName);
        }
        return normalizedName.includes(normalizedQuery);
      });
    },
    [participants],
  );

  const { searchQueryInProgress, searchResults } = useSearch({
    searchFn: activeUsersSearchFnFromProps ?? activeUsersSearchFn,
    debounceInterval: debounceSearchInterval,
    searchQuery,
  });

  return (
    <SearchResults<StreamVideoParticipant>
      EmptySearchResultComponent={EmptyParticipantSearchList}
      LoadingIndicator={LoadingIndicator}
      searchQueryInProgress={searchQueryInProgress}
      searchResults={searchQuery ? searchResults : participants}
      SearchResultList={CallParticipantListing}
    />
  );
};

const BlockedUsersSearchResults = ({
  blockedUsersSearchFn: blockedUsersSearchFnFromProps,
  debounceSearchInterval,
  searchQuery,
}: Pick<
  CallParticipantListProps,
  'blockedUsersSearchFn' | 'debounceSearchInterval'
> & { searchQuery: string }) => {
  const blockedUsers = useCallBlockedUserIds();

  const blockedUsersSearchFn = useCallback(
    async (queryString: string) => {
      const normalizedQuery = queryString.toLowerCase();
      return blockedUsers.filter((userId) =>
        userId.toLowerCase().includes(normalizedQuery),
      );
    },
    [blockedUsers],
  );

  const { searchQueryInProgress, searchResults } = useSearch({
    searchFn: blockedUsersSearchFnFromProps ?? blockedUsersSearchFn,
    debounceInterval: debounceSearchInterval,
    searchQuery,
  });

  return (
    <SearchResults<string>
      EmptySearchResultComponent={EmptyParticipantSearchList}
      LoadingIndicator={LoadingIndicator}
      searchQueryInProgress={searchQueryInProgress}
      searchResults={searchQuery ? searchResults : blockedUsers}
      SearchResultList={BlockedUserListing}
    />
  );
};

const ToggleButton = forwardRef<HTMLButtonElement, ToggleMenuButtonProps>(
  function ToggleButtonRender(props, ref) {
    const { t } = useI18n();
    return (
      <IconButton
        className="str-video__participant-list__filter-button"
        active={props.menuShown}
        size="sm"
        variant="secondary"
        ref={ref}
        icon="filter"
        aria-label={t(
          'participantList.filter.ariaLabel',
          'Filter participants',
        )}
      />
    );
  },
);
