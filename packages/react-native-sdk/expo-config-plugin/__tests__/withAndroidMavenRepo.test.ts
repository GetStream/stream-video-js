import type { AndroidConfig } from '@expo/config-plugins';
import { WarningAggregator } from '@expo/config-plugins';
import type { ExpoConfig } from '@expo/config-types';
import withAndroidMavenRepo, {
  addStreamMavenRepo,
  EXTRA_MAVEN_REPOS_PROPERTY,
  STREAM_MAVEN_REPO_URL,
} from '../src/withAndroidMavenRepo';

type PropertiesItem = AndroidConfig.Properties.PropertiesItem;

interface CustomExpoConfig extends ExpoConfig {
  modResults: PropertiesItem[];
}

// the real withGradleProperties doesnt return the updated config
// so we mock it to return the updated config using the callback we pass in the actual implementation
jest.mock('@expo/config-plugins', () => {
  const originalModule = jest.requireActual('@expo/config-plugins');
  return {
    ...originalModule,
    WarningAggregator: {
      ...originalModule.WarningAggregator,
      addWarningAndroid: jest.fn(),
    },
    withGradleProperties: jest.fn((config, callback) => {
      const updatedConfig: CustomExpoConfig = callback(
        config as CustomExpoConfig,
      );
      return updatedConfig;
    }),
  };
});

const getRepos = (properties: PropertiesItem[]) => {
  const property = properties.find(
    (item) =>
      item.type === 'property' && item.key === EXTRA_MAVEN_REPOS_PROPERTY,
  );
  if (!property || property.type !== 'property') return undefined;
  return JSON.parse(property.value);
};

const withRepos = (value: string): PropertiesItem[] => [
  { type: 'comment', value: 'Project-wide Gradle settings.' },
  { type: 'property', key: 'hermesEnabled', value: 'true' },
  { type: 'property', key: EXTRA_MAVEN_REPOS_PROPERTY, value },
];

describe('withStreamVideoReactNativeSDKAndroidMavenRepo', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should add the Stream repo when the property is missing', () => {
    const inputConfig: CustomExpoConfig = {
      name: 'test-app',
      slug: 'test-app',
      modResults: [{ type: 'property', key: 'hermesEnabled', value: 'true' }],
    };

    const updatedConfig = withAndroidMavenRepo(inputConfig, {}) as
      CustomExpoConfig | undefined;

    expect(getRepos(updatedConfig!.modResults)).toEqual([
      { url: STREAM_MAVEN_REPO_URL },
    ]);
    expect(updatedConfig!.modResults).toContainEqual({
      type: 'property',
      key: 'hermesEnabled',
      value: 'true',
    });
  });

  it('should keep existing repos and append the Stream repo', () => {
    const existing = [
      'https://example.com/maven',
      { url: 'https://example.org/maven', authentication: 'basic' },
    ];
    const properties = addStreamMavenRepo(withRepos(JSON.stringify(existing)));

    expect(getRepos(properties)).toEqual([
      ...existing,
      { url: STREAM_MAVEN_REPO_URL },
    ]);
  });

  it('should not duplicate the Stream repo declared as an object', () => {
    const existing = JSON.stringify([
      { url: 'https://example.com/maven' },
      { url: STREAM_MAVEN_REPO_URL },
    ]);
    const properties = addStreamMavenRepo(withRepos(existing));

    expect(getRepos(properties)).toEqual(JSON.parse(existing));
  });

  it('should not duplicate the Stream repo declared as a string', () => {
    const existing = JSON.stringify([STREAM_MAVEN_REPO_URL]);
    const properties = addStreamMavenRepo(withRepos(existing));

    expect(getRepos(properties)).toEqual([STREAM_MAVEN_REPO_URL]);
  });

  it('should replace an invalid value and warn', () => {
    const properties = addStreamMavenRepo(withRepos('not-json'));

    expect(getRepos(properties)).toEqual([{ url: STREAM_MAVEN_REPO_URL }]);
    expect(WarningAggregator.addWarningAndroid).toHaveBeenCalledTimes(1);
  });

  it('should be idempotent', () => {
    const once = addStreamMavenRepo([]);
    const twice = addStreamMavenRepo(once);

    expect(
      twice.filter(
        (item) =>
          item.type === 'property' && item.key === EXTRA_MAVEN_REPOS_PROPERTY,
      ),
    ).toHaveLength(1);
    expect(getRepos(twice)).toEqual([{ url: STREAM_MAVEN_REPO_URL }]);
  });
});
