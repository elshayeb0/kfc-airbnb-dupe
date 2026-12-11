export class ConfigurationError extends Error {
  constructor(message: string) { super(message); this.name = 'ConfigurationError'; }
}
export const APP_CONFIG = Symbol('APP_CONFIG');
export interface DatabaseConfig {
  readonly uri: string; readonly name: string; readonly applicationName: string;
  readonly expectedTestName: string | null;
}
/** GEN-01-B: SMTP delivery settings; user and pass are both present or both null. Never logged. */
export interface SmtpConfig {
  readonly host: string; readonly port: number; readonly secure: boolean;
  readonly user: string | null; readonly pass: string | null; readonly from: string;
}
/**
 * ACC-02/ACC-07/GEN-01-B: optional email identity features. Disabled (the default) leaves every mandatory flow
 * unchanged and needs no SMTP; enabled requires SMTP settings and a 32-byte payload-encryption key. Never logged.
 */
export interface IdentityConfig {
  readonly enabled: boolean;
  readonly smtp: SmtpConfig | null;
  readonly payloadKey: Buffer | null;
}
export type GoogleAuthConfig =
  | {
      readonly enabled: false;
      readonly clientId: null;
      readonly clientSecret: null;
      readonly redirectUri: null;
    }
  | {
      readonly enabled: true;
      readonly clientId: string;
      readonly clientSecret: string;
      readonly redirectUri: string;
    };

export interface AppConfig {
  readonly environment: 'development' | 'test' | 'production';
  readonly port: number; readonly apiOrigin: string; readonly webOrigin: string;
  readonly database: DatabaseConfig | null; readonly authSecret: string | null;
  readonly stripeWebhookSecret: string | null;
  /** PAY-01: Stripe test-mode secret key only; null leaves payment creation explicitly unconfigured. Never logged. */
  readonly stripeSecretKey: string | null;
  /** ITN-18: server-only FXRatesAPI key; null leaves the daily refresh unconfigured (cached rates or 503 only). Never logged. */
  readonly fxRatesApiKey: string | null;
  /** ACC-02/ACC-07/GEN-01-B: BONUS_IDENTITY_ENABLED with its SMTP and EMAIL_PAYLOAD_KEY settings. */
  readonly identity: IdentityConfig;
  readonly googleAuth: GoogleAuthConfig;
  /** FLT-27: explicit disposable-database acceptance gate, not a production switch. */
  readonly flightModificationAcceptance?: boolean;
  /** FLT-27: explicit deployment activation; false unless separately qualified and enabled. */
  readonly flightModificationRuntimeEnabled?: boolean;
}
function required(env: NodeJS.ProcessEnv, key: string): string {
  const value: string | undefined = env[key];
  if (!value?.trim()) throw new ConfigurationError(`Configuration requires ${key}; see apps/api/.env.example`);
  return value;
}
function origin(value: string, key: string, production: boolean): string {
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new ConfigurationError(`${key} must be a valid HTTP(S) origin`); }
  if (parsed.origin !== value || !['http:', 'https:'].includes(parsed.protocol)) throw new ConfigurationError(`${key} must contain only an HTTP(S) origin`);
  if (production && parsed.protocol !== 'https:') throw new ConfigurationError(`${key} requires HTTPS in production`);
  if (!production && parsed.protocol === 'http:' && parsed.hostname !== 'localhost') throw new ConfigurationError(`${key}: native HTTP development requires localhost for Secure cookies`);
  return value;
}
/** ACC-02/ACC-07/GEN-01-B: validate the optional identity settings; when disabled, SMTP values are ignored. */
function identityConfig(env: NodeJS.ProcessEnv): IdentityConfig {
  const flag: string = env['BONUS_IDENTITY_ENABLED']?.trim() ?? '';
  if (flag !== '' && flag !== 'true' && flag !== 'false') throw new ConfigurationError('BONUS_IDENTITY_ENABLED must be true or false');
  if (flag !== 'true') return { enabled: false, smtp: null, payloadKey: null };
  const host: string = required(env, 'SMTP_HOST').trim();
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host)) throw new ConfigurationError('SMTP_HOST must be a host name or address');
  const rawPort: string = required(env, 'SMTP_PORT').trim();
  const port: number = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) throw new ConfigurationError('SMTP_PORT must be an integer from 1 to 65535');
  const secureFlag: string = env['SMTP_SECURE']?.trim() ?? 'false';
  if (secureFlag !== 'true' && secureFlag !== 'false') throw new ConfigurationError('SMTP_SECURE must be true or false');
  const user: string | null = env['SMTP_USER']?.trim() ? env['SMTP_USER'].trim() : null;
  const pass: string | null = env['SMTP_PASS']?.length ? env['SMTP_PASS'] : null;
  if ((user === null) !== (pass === null)) throw new ConfigurationError('SMTP_USER and SMTP_PASS must be set together or both left empty');
  const from: string = required(env, 'SMTP_FROM').trim();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(from)) throw new ConfigurationError('SMTP_FROM must be a plain sender email address');
  const rawKey: string = required(env, 'EMAIL_PAYLOAD_KEY').trim();
  const payloadKey: Buffer = Buffer.from(rawKey, 'base64');
  if (!/^[A-Za-z0-9+/]{43}=$/.test(rawKey) || payloadKey.length !== 32) throw new ConfigurationError('EMAIL_PAYLOAD_KEY must be 32 random bytes encoded as base64 (44 characters)');
  return { enabled: true, smtp: { host, port, secure: secureFlag === 'true', user, pass, from }, payloadKey };
}
/** Optional Google authentication; credentials remain server-side. */
function googleAuthConfig(
  env: NodeJS.ProcessEnv,
  webOrigin: string,
): GoogleAuthConfig {
  const flag = env['GOOGLE_AUTH_ENABLED']?.trim() ?? '';

  if (flag !== '' && flag !== 'true' && flag !== 'false') {
    throw new ConfigurationError(
      'GOOGLE_AUTH_ENABLED must be true or false',
    );
  }

  if (flag !== 'true') {
    return {
      enabled: false,
      clientId: null,
      clientSecret: null,
      redirectUri: null,
    };
  }

  const clientId = required(env, 'GOOGLE_CLIENT_ID').trim();
  const clientSecret = required(env, 'GOOGLE_CLIENT_SECRET');

  if (!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    throw new ConfigurationError('GOOGLE_CLIENT_ID is invalid');
  }

  if (!/^[\x21-\x7e]{1,512}$/.test(clientSecret)) {
    throw new ConfigurationError('GOOGLE_CLIENT_SECRET is invalid');
  }

  return {
    enabled: true,
    clientId,
    clientSecret,
    redirectUri: `${webOrigin}/api/auth/google/callback`,
  };
}

/** FLT-27: one fail-closed gate for HTTP composition, settlement dispatch and startup index checks. */
export function isFlightModificationEnabled(config: AppConfig): boolean {
  const isolated: boolean = config.flightModificationAcceptance === true;
  const runtime: boolean = config.flightModificationRuntimeEnabled === true;
  if (!isolated && !runtime) return false;
  const database: DatabaseConfig | null = config.database;
  if (database === null) throw new ConfigurationError('FLT-27 activation requires DATABASE_ENABLED=true');
  if (isolated) {
    if (runtime || config.environment !== 'test' || !database.name.startsWith('giu_airbnb_test_') ||
      database.name !== database.expectedTestName || database.name === database.applicationName) {
      throw new ConfigurationError('FLT-27 acceptance requires its isolated test database and cannot enable runtime activation');
    }
    return true;
  }
  if (config.environment === 'test' || database.name.startsWith('giu_airbnb_test_')) {
    throw new ConfigurationError('FLT27_ENABLED requires a non-test deployment; use the isolated acceptance gate for tests');
  }
  if (config.stripeSecretKey === null || config.stripeWebhookSecret === null) {
    throw new ConfigurationError('FLT27_ENABLED requires STRIPE_SECRET_KEY in test mode and STRIPE_WEBHOOK_SECRET');
  }
  return true;
}

/** Validate explicit configuration without logging credential values. */
export function readConfig(env: NodeJS.ProcessEnv): AppConfig {
  const environment: string = required(env, 'NODE_ENV');
  if (environment !== 'development' && environment !== 'test' && environment !== 'production') throw new ConfigurationError('NODE_ENV must be development, test or production');
  const rawPort: string = required(env, 'API_PORT');
  const port: number = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < (environment === 'test' ? 0 : 1) || port > 65535) throw new ConfigurationError('API_PORT must be an integer from 1 to 65535 (0 allowed in tests)');
  const apiOrigin: string = origin(required(env, 'API_ORIGIN'), 'API_ORIGIN', environment === 'production');
  const webOrigin: string = origin(required(env, 'WEB_ORIGIN'), 'WEB_ORIGIN', environment === 'production');
  const enabled: string = required(env, 'DATABASE_ENABLED');
  if (enabled !== 'true' && enabled !== 'false') throw new ConfigurationError('DATABASE_ENABLED must be true or false');
  if (environment === 'production' && enabled !== 'true') throw new ConfigurationError('Production requires DATABASE_ENABLED=true');
  let database: DatabaseConfig | null = null;
  let authSecret: string | null = null;
  if (enabled === 'true') {
    const uri: string = required(env, 'MONGODB_URI');
    if (!/^mongodb(?:\+srv)?:\/\//.test(uri)) throw new ConfigurationError('MONGODB_URI must use mongodb:// or mongodb+srv://');
    const name: string = required(env, 'DATABASE_NAME');
    const applicationName: string = environment === 'test' ? required(env, 'APP_DATABASE_NAME') : name;
    for (const entry of [name, applicationName]) if (!/^[A-Za-z0-9_-]{1,63}$/.test(entry)) throw new ConfigurationError('Database names must contain only letters, digits, underscores and hyphens');
    if (applicationName.startsWith('giu_airbnb_test_') || (environment !== 'test' && name.startsWith('giu_airbnb_test_'))) throw new ConfigurationError('Application databases cannot use the reserved giu_airbnb_test_ namespace');
    const expectedTestName: string | null = environment === 'test' ? required(env, 'TEST_DATABASE_NAME') : null;
    if (environment === 'test' && (name !== expectedTestName || name === applicationName || !name.startsWith('giu_airbnb_test_'))) throw new ConfigurationError('Test database must match TEST_DATABASE_NAME and differ from APP_DATABASE_NAME');
    if (environment !== 'test' && !/^aero_eval_egp_[a-z0-9_]{1,40}$/.test(name)) throw new ConfigurationError('EGP release requires a fresh isolated aero_eval_egp_ database; existing USD application databases are forbidden');
    authSecret = required(env, 'AUTH_SECRET');
    if (authSecret.length < 32) throw new ConfigurationError('AUTH_SECRET must contain at least 32 characters');
    database = { uri, name, applicationName, expectedTestName };
  }
  const stripeWebhookSecret: string | null = env['STRIPE_WEBHOOK_SECRET']?.trim() ? env['STRIPE_WEBHOOK_SECRET'] : null;
  if (stripeWebhookSecret !== null && !stripeWebhookSecret.startsWith('whsec_')) throw new ConfigurationError('STRIPE_WEBHOOK_SECRET must be the signing secret for this webhook endpoint');
  const stripeSecretKey: string | null = env['STRIPE_SECRET_KEY']?.trim() ? env['STRIPE_SECRET_KEY'] : null;
  if (stripeSecretKey !== null && !/^sk_test_[A-Za-z0-9]+$/.test(stripeSecretKey)) throw new ConfigurationError('STRIPE_SECRET_KEY must be a Stripe test-mode secret key (sk_test_...); live and publishable keys are rejected');
  const fxRatesApiKey: string | null = env['FX_RATES_API_KEY']?.trim() ? env['FX_RATES_API_KEY'].trim() : null;
  if (fxRatesApiKey !== null && !/^[\x21-\x7E]{8,512}$/.test(fxRatesApiKey)) throw new ConfigurationError('FX_RATES_API_KEY must be a single printable token of 8 to 512 characters without spaces');
  const identity: IdentityConfig = identityConfig(env);
  if (identity.enabled && database === null) throw new ConfigurationError('BONUS_IDENTITY_ENABLED requires DATABASE_ENABLED=true');
  const googleAuth = googleAuthConfig(env, webOrigin);

  if (googleAuth.enabled && database === null) {
    throw new ConfigurationError(
      'GOOGLE_AUTH_ENABLED requires DATABASE_ENABLED=true',
    );
  }

  const modificationFlag: string = env['FLT27_ISOLATED_ACCEPTANCE_ENABLED']?.trim() ?? 'false';
  if (!['true', 'false'].includes(modificationFlag)) throw new ConfigurationError('FLT27_ISOLATED_ACCEPTANCE_ENABLED must be true or false');
  if (modificationFlag === 'true' && (environment !== 'test' || database === null)) throw new ConfigurationError('FLT-27 acceptance is restricted to isolated test databases until migration qualification');
  const runtimeFlag: string = env['FLT27_ENABLED']?.trim() ?? 'false';
  if (!['true', 'false'].includes(runtimeFlag)) throw new ConfigurationError('FLT27_ENABLED must be true or false');
  const config: AppConfig = {
    environment, port, apiOrigin, webOrigin, database,
    flightModificationAcceptance: modificationFlag === 'true',
    flightModificationRuntimeEnabled: runtimeFlag === 'true',
    authSecret, stripeWebhookSecret, stripeSecretKey,
    fxRatesApiKey, identity, googleAuth,
  };
  isFlightModificationEnabled(config);
  return config;
}
