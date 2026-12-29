export type AppConfig = {
  apiKey: string;
  secret: string;
  // a link to the app that can be opened in a browser:
  // https://sample.app/rooms/join/{type}/{id}?user_id={userId}&user_name={user_name}&token={token}&api_key={api_key}
  // supported replacements:
  // - {type}, {id},
  // - {userId}, {user_name}, {token},
  // - {api_key}
  deepLink?: string;
  defaultCallType?: string;
};

export type SampleAppCallConfig = {
  [appType: string]: AppConfig | undefined;
};

export type AppEnvironment = 'pronto' | 'demo' | (string & {});

const config: SampleAppCallConfig = JSON.parse(
  process.env.SAMPLE_APP_CALL_CONFIG || '{}',
);

// 'pronto' stands for the app this deployment is configured with, so its own
// keys win over an entry in the config. See lib/tokenPolicy.ts
const apiKey = process.env.STREAM_API_KEY;
const secret = process.env.STREAM_SECRET_KEY;
if (apiKey && secret) {
  config.pronto = { ...config.pronto, apiKey, secret };
}

// only the pronto-sales deployment creates pronto-sales tokens, with its own keys
delete config['pronto-sales'];

export const getEnvironmentConfig = (env: AppEnvironment) => {
  const appConfig = config[env];
  if (!appConfig) {
    throw new Error(`Invalid environment: ${env}`);
  }

  if (!appConfig.apiKey || !appConfig.secret) {
    throw new Error(`Environment '${env}' is not configured properly.`);
  }

  return appConfig;
};
