import type { AndroidConfig } from '@expo/config-plugins';
import {
  type ConfigPlugin,
  WarningAggregator,
  withGradleProperties,
} from '@expo/config-plugins';
import type { ConfigProps } from './common/types';

type PropertiesItem = AndroidConfig.Properties.PropertiesItem;

type MavenRepo = string | { url?: string; [key: string]: unknown };

export const EXTRA_MAVEN_REPOS_PROPERTY = 'android.extraMavenRepos';

export const STREAM_MAVEN_REPO_URL = 'https://stream-io-repo.com';

const getRepoUrl = (repo: MavenRepo) =>
  typeof repo === 'string' ? repo : repo?.url;

const parseRepos = (value: string): MavenRepo[] | undefined => {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Adds Stream's Maven repository to `android.extraMavenRepos` in
 * `android/gradle.properties`. Expo's autolinking adds these repositories to
 * every Gradle project from the settings script, so they are also used when
 * Gradle runs with `--configure-on-demand` (which `expo run:android` passes),
 * where the repository that `@stream-io/react-native-webrtc` declares in its
 * own build.gradle is not searched.
 *
 * The existing value is merged, not overwritten, so repositories added by the
 * app or by other plugins (such as expo-build-properties) are kept.
 */
export const addStreamMavenRepo = (
  properties: PropertiesItem[],
): PropertiesItem[] => {
  const property = properties.find(
    (item) =>
      item.type === 'property' && item.key === EXTRA_MAVEN_REPOS_PROPERTY,
  );
  if (!property || property.type !== 'property') {
    properties.push({
      type: 'property',
      key: EXTRA_MAVEN_REPOS_PROPERTY,
      value: JSON.stringify([{ url: STREAM_MAVEN_REPO_URL }]),
    });
    return properties;
  }

  const repos = parseRepos(property.value);
  if (!repos) {
    WarningAggregator.addWarningAndroid(
      EXTRA_MAVEN_REPOS_PROPERTY,
      `Could not parse ${EXTRA_MAVEN_REPOS_PROPERTY} in gradle.properties as a JSON array, replacing it with [{"url":"${STREAM_MAVEN_REPO_URL}"}].`,
    );
    property.value = JSON.stringify([{ url: STREAM_MAVEN_REPO_URL }]);
    return properties;
  }

  const hasStreamRepo = repos.some(
    (repo) => getRepoUrl(repo) === STREAM_MAVEN_REPO_URL,
  );
  if (!hasStreamRepo) {
    property.value = JSON.stringify([...repos, { url: STREAM_MAVEN_REPO_URL }]);
  }
  return properties;
};

const withStreamVideoReactNativeSDKAndroidMavenRepo: ConfigPlugin<
  ConfigProps
> = (configuration) => {
  return withGradleProperties(configuration, (config) => {
    config.modResults = addStreamMavenRepo(config.modResults);
    return config;
  });
};

export default withStreamVideoReactNativeSDKAndroidMavenRepo;
