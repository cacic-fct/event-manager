export interface RateLimitPolicy {
  readonly name: string;
  readonly windowMs: number;
  readonly freeAttempts: number;
  readonly baseCooldownMs: number;
  readonly maxCooldownMs: number;
  readonly maxAttempts?: number;
  readonly cooldownAfterFreeAttempts?: boolean;
  readonly slidingWindow?: boolean;
}

const minute = 60_000;

export const RATE_LIMIT_POLICIES = {
  notificationPushRegistration: {
    name: 'notification-push-registration',
    windowMs: minute,
    freeAttempts: 20,
    baseCooldownMs: minute,
    maxCooldownMs: minute,
    maxAttempts: 20,
  },
  mcpAuthenticate: {
    name: 'mcp-authenticate',
    windowMs: minute,
    freeAttempts: 120,
    baseCooldownMs: minute,
    maxCooldownMs: minute,
    maxAttempts: 120,
  },
  mcpOperations: {
    name: 'mcp-operations',
    windowMs: minute,
    freeAttempts: 60,
    baseCooldownMs: minute,
    maxCooldownMs: minute,
    maxAttempts: 60,
  },
  authPasswordLogin: {
    name: 'auth-password-login',
    windowMs: 15 * minute,
    freeAttempts: 5,
    baseCooldownMs: 30_000,
    maxCooldownMs: 15 * minute,
    maxAttempts: 20,
  },
  authCallback: {
    name: 'auth-callback',
    windowMs: 15 * minute,
    freeAttempts: 20,
    baseCooldownMs: 5_000,
    maxCooldownMs: minute,
    maxAttempts: 60,
  },
  authRefresh: {
    name: 'auth-refresh',
    windowMs: 15 * minute,
    freeAttempts: 30,
    baseCooldownMs: 5_000,
    maxCooldownMs: minute,
    maxAttempts: 60,
  },
  authLogout: {
    name: 'auth-logout',
    windowMs: 15 * minute,
    freeAttempts: 30,
    baseCooldownMs: 5_000,
    maxCooldownMs: minute,
    maxAttempts: 60,
  },
  onlineAttendanceConfirmation: {
    name: 'online-attendance-confirmation',
    windowMs: 15 * minute,
    freeAttempts: 0,
    baseCooldownMs: 2_000,
    maxCooldownMs: minute,
    maxAttempts: 3,
  },
  standaloneEventSubscription: {
    name: 'standalone-event-subscription',
    windowMs: 15 * minute,
    freeAttempts: 4,
    baseCooldownMs: 30_000,
    maxCooldownMs: 10 * minute,
  },
  majorEventSubscription: {
    name: 'major-event-subscription',
    windowMs: 15 * minute,
    freeAttempts: 4,
    baseCooldownMs: 30_000,
    maxCooldownMs: 10 * minute,
  },
  eventInterest: {
    name: 'event-interest',
    windowMs: 15 * minute,
    freeAttempts: 20,
    baseCooldownMs: 5_000,
    maxCooldownMs: minute,
    maxAttempts: 60,
  },
  receiptUpload: {
    name: 'receipt-upload',
    windowMs: 2 * 60 * minute,
    freeAttempts: 1,
    baseCooldownMs: minute,
    maxCooldownMs: 30 * minute,
  },
  publicCertificateValidation: {
    name: 'public-certificate-validation',
    windowMs: minute,
    freeAttempts: 5,
    baseCooldownMs: minute,
    maxCooldownMs: minute,
    maxAttempts: 5,
  },
  publicCertificateDownload: {
    name: 'public-certificate-download',
    windowMs: minute,
    freeAttempts: 10,
    baseCooldownMs: minute,
    maxCooldownMs: minute,
    maxAttempts: 10,
  },
  publicCertificatePreview: {
    name: 'public-certificate-preview',
    windowMs: minute,
    // Three admitted previews, each with ten polls and one AVIF request.
    freeAttempts: 33,
    baseCooldownMs: minute,
    maxCooldownMs: minute,
    maxAttempts: 33,
  },
  currentUserCertificateArchive: {
    name: 'current-user-certificate-archive',
    windowMs: 24 * 60 * minute,
    freeAttempts: 3,
    baseCooldownMs: 5 * minute,
    maxCooldownMs: 2 * 60 * minute,
    cooldownAfterFreeAttempts: true,
    slidingWindow: true,
  },
  publicEvents: {
    name: 'public-events',
    windowMs: minute,
    freeAttempts: 60,
    baseCooldownMs: minute,
    maxCooldownMs: minute,
    maxAttempts: 60,
  },
  publicRealtimeEvents: {
    name: 'public-realtime-events',
    windowMs: minute,
    // Shared campus/carrier IPs need room for initial connections and reconnects.
    freeAttempts: 1200,
    baseCooldownMs: minute,
    maxCooldownMs: minute,
    maxAttempts: 1200,
  },
  publicAnalytics: {
    name: 'public-analytics-tunnel',
    windowMs: minute,
    freeAttempts: 30,
    baseCooldownMs: 5_000,
    maxCooldownMs: minute,
    maxAttempts: 60,
  },
  publicWeather: {
    name: 'public-weather',
    windowMs: minute,
    freeAttempts: 30,
    baseCooldownMs: 5_000,
    maxCooldownMs: minute,
    maxAttempts: 60,
  },
  scheduleChanges: {
    name: 'schedule-changes',
    windowMs: minute,
    freeAttempts: 40,
    baseCooldownMs: 3000,
    maxCooldownMs: minute,
    maxAttempts: 80,
  },
  currentUserMyDay: {
    name: 'current-user-my-day',
    windowMs: 5 * minute,
    freeAttempts: 30,
    baseCooldownMs: 5_000,
    maxCooldownMs: minute,
    maxAttempts: 60,
  },
} as const satisfies Record<string, RateLimitPolicy>;
