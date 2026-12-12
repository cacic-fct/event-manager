import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  Service,
  DestroyRef,
  Injector,
  PLATFORM_ID,
  REQUEST,
  RESPONSE_INIT,
  computed,
  inject,
  isDevMode,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { CacicAccountPrivacyService } from '@cacic-fct/account-manager-privacy';
import type { Permission } from '@cacic-fct/shared-permissions';
import {
  EMPTY,
  Observable,
  catchError,
  finalize,
  firstValueFrom,
  map,
  shareReplay,
  switchMap,
  tap,
  throwError,
  timeout,
} from 'rxjs';
import { AuthOnlineStatusService } from './auth-online-status.service';
import { AuthenticatedUser, AuthRefreshResult, PasswordLoginResult } from './auth.types';
import type { LoginOptions } from './auth.types';
import { AUTH_ONBOARDING_ENFORCEMENT_ENABLED } from './auth-onboarding-enforcement.token';
import { SilentSsoService } from './silent-sso.service';
import { CacicAnalyticsService } from '../observability/analytics.service';
import { CacicProductAnalyticsService } from '../observability/product-analytics.service';

type LogoutResponse = {
  success: boolean;
  globalLogoutComplete: boolean;
  logoutUrl?: string;
};

type CookieExpiredLogoutFailure = {
  logoutUrl?: string;
};

@Service()
export class AuthService {
  private readonly accountLoginUrl = 'https://account.cacic.com.br/api/auth/login';
  private readonly onboardingReturnStorageKey = 'cacic-eventos:onboarding-return-url';
  private readonly onboardingRefreshAttemptStorageKey = 'cacic-eventos:onboarding-refresh-attempted';
  private readonly silentSsoAttemptStorageKey = 'cacic-eventos:silent-sso-attempted';
  private readonly postLogoutRedirectStorageKey = 'cacic-eventos:post-logout-redirect';
  private readonly accountTrackingSyncTimeoutMs = 2_000;

  private readonly http = inject(HttpClient);
  private readonly productAnalytics = inject(CacicProductAnalyticsService, { optional: true });
  private readonly injector = inject(Injector);
  private readonly accountPrivacy = inject(CacicAccountPrivacyService);
  private readonly document = inject(DOCUMENT);
  private readonly request = inject(REQUEST, { optional: true });
  private readonly response = inject(RESPONSE_INIT, { optional: true });
  private readonly platformId = inject(PLATFORM_ID);
  private readonly onlineStatus = inject(AuthOnlineStatusService);
  private readonly isOnboardingEnforcementEnabled = inject(AUTH_ONBOARDING_ENFORCEMENT_ENABLED);
  private readonly silentSso = inject(SilentSsoService);

  private refreshRequest$: Observable<AuthRefreshResult> | null = null;
  private authenticationRecovery: Promise<boolean> | null = null;
  private onboardingCheck: Promise<boolean> | null = null;
  private onboardingRedirectStarted = false;
  private refreshTimerId: ReturnType<typeof setTimeout> | null = null;
  private refreshExpiresAt: number | null = null;
  private readonly beforeLogoutCleanups = new Set<() => void | Promise<void>>();

  readonly user = signal<AuthenticatedUser | null>(null);
  readonly initialized = signal(false);
  readonly roles = computed(() => this.user()?.roles ?? []);
  readonly scopes = computed(() => this.user()?.scopes ?? []);
  readonly isAuthenticated = computed(() => Boolean(this.user()));

  constructor() {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    const onPageShow = (event: PageTransitionEvent): void => {
      if (!event.persisted || !this.onboardingRedirectStarted) {
        return;
      }

      // Back/Forward can restore this service with the previous redirect guard
      // still set. Recheck the account in case onboarding was completed meanwhile.
      this.onboardingRedirectStarted = false;
      void this.refreshMe().catch((error: unknown) => {
        this.logUnexpectedAuthError('Onboarding recheck after history restoration failed', error);
      });
    };

    window.addEventListener('pageshow', onPageShow);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('pageshow', onPageShow));
  }

  async initialize(): Promise<void> {
    try {
      if (!isPlatformBrowser(this.platformId)) {
        return;
      }

      this.restoreOnboardingFragment();
      if (await this.loadCurrentUser()) {
        await this.redirectToOnboardingIfNeeded();
        return;
      }

      if (this.onlineStatus.isOnline()) {
        await this.checkExistingSsoSession();
      }
    } catch (error) {
      this.logUnexpectedAuthError('Auth initialization failed', error);
      if (this.isExpectedUnauthenticatedError(error)) {
        this.clearSession();
      }
    } finally {
      this.initialized.set(true);
    }
  }

  async login(options?: LoginOptions): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) {
      if (this.request && this.response) {
        const headers = new Headers(this.response.headers);
        headers.set('Location', this.buildLoginRedirectUrl(options));
        headers.set('Cache-Control', 'no-store, max-age=0');
        this.response.headers = headers;
        this.response.status = 302;
      }
      return;
    }

    this.removeSessionStorageItem(this.postLogoutRedirectStorageKey);
    this.removeSessionStorageItem(this.silentSsoAttemptStorageKey);
    this.productAnalytics?.record(options?.source === 'guard' ? 'login_guard_redirect' : 'login_button_attempt');
    window.location.assign(this.buildLoginRedirectUrl(options));
  }

  /** Share one restoration attempt between guards for the same unauthenticated session. */
  async ensureAuthenticated(options?: Pick<LoginOptions, 'returnTo'>): Promise<boolean> {
    if (this.isAuthenticated()) {
      try {
        return await this.redirectToOnboardingIfNeeded(options?.returnTo);
      } catch (error) {
        if (this.isExpectedUnauthenticatedError(error)) {
          return false;
        }
        throw error;
      }
    }
    if (!isPlatformBrowser(this.platformId)) {
      return false;
    }

    this.authenticationRecovery ??= firstValueFrom(this.refreshTokenSilently().pipe(timeout({ first: 10_000 })))
      .then(async () => {
        const onboarded = await this.redirectToOnboardingIfNeeded(options?.returnTo, true);
        const authenticated = this.isAuthenticated();
        // Only failed attempts are memoized. A successful recovery must not
        // outlive the session if a later /me request clears the user.
        if (authenticated) {
          this.authenticationRecovery = null;
        }
        return authenticated && onboarded;
      })
      .catch((error: unknown) => {
        if (this.isExpectedUnauthenticatedError(error)) {
          return false;
        }
        this.authenticationRecovery = null;
        throw error;
      });
    return this.authenticationRecovery;
  }

  async passwordLogin(email: string, password: string): Promise<AuthenticatedUser> {
    if (!isDevMode()) {
      throw new Error('Password login is available only in development.');
    }

    const result = await firstValueFrom(
      this.http.post<PasswordLoginResult>('/api/auth/password-login', {
        email,
        password,
      }),
    );

    this.user.set(result.user);
    this.removeSessionStorageItem(this.postLogoutRedirectStorageKey);
    this.removeSessionStorageItem(this.silentSsoAttemptStorageKey);
    this.scheduleRefresh(result.expiresAt);
    this.refreshAccountTrackingCookiesBestEffort();
    await this.redirectToOnboardingIfNeeded();

    return result.user;
  }

  loginWithExistingSsoSession(): void {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    if (this.hasSilentSsoFailureMarker()) {
      return;
    }

    if (this.getSessionStorageItem(this.silentSsoAttemptStorageKey)) {
      return;
    }

    this.setSessionStorageItem(this.silentSsoAttemptStorageKey, 'true');

    window.location.assign(
      this.buildLoginRedirectUrl({
        prompt: 'none',
      }),
    );
  }

  private async checkExistingSsoSession(): Promise<void> {
    if (this.hasSilentSsoFailureMarker() || this.getSessionStorageItem(this.silentSsoAttemptStorageKey)) {
      return;
    }

    this.setSessionStorageItem(this.silentSsoAttemptStorageKey, 'true');

    try {
      const result = await this.silentSso.check();
      if (result === 'authenticated' && (await this.loadCurrentUser())) {
        await this.redirectToOnboardingIfNeeded();
      }
    } catch (error) {
      this.productAnalytics?.record('silent_sso_failed');
      this.logUnexpectedAuthError('Silent SSO check failed; falling back to redirect', error);
      this.removeSessionStorageItem(this.silentSsoAttemptStorageKey);
      this.loginWithExistingSsoSession();
    }
  }

  async logout(): Promise<void> {
    const refreshExpiresAt = this.refreshExpiresAt;
    this.clearRefreshTimer();
    if (this.beforeLogoutCleanups.size > 0) {
      await this.runBeforeLogoutCleanups();
    }

    if (isPlatformBrowser(this.platformId)) {
      const postLogoutRedirectUri = this.getPostLogoutRedirectUri();

      try {
        const { logoutUrl } = await firstValueFrom(
          this.http.post<LogoutResponse>('/api/auth/logout', {
            postLogoutRedirectUri,
          }),
        );

        this.completeLocalLogout();

        if (logoutUrl) {
          window.location.assign(logoutUrl);
          return;
        }

        window.location.assign(postLogoutRedirectUri);
        return;
      } catch (error) {
        this.logUnexpectedAuthError('Logout failed', error);
        const cookieExpiredFailure = this.readCookieExpiredLogoutFailure(error);
        if (cookieExpiredFailure) {
          this.completeLocalLogout();
          window.location.assign(cookieExpiredFailure.logoutUrl || postLogoutRedirectUri);
          return;
        }

        if (refreshExpiresAt !== null) {
          this.scheduleRefresh(refreshExpiresAt);
        }
        throw error;
      }
    }

    this.clearSession();
  }

  registerBeforeLogoutCleanup(cleanup: () => void | Promise<void>): () => void {
    this.beforeLogoutCleanups.add(cleanup);

    return () => this.beforeLogoutCleanups.delete(cleanup);
  }

  async refreshMe(): Promise<void> {
    if (await this.loadCurrentUser()) {
      await this.redirectToOnboardingIfNeeded();
      return;
    }

    try {
      await firstValueFrom(this.refreshTokenSilently());
      await this.redirectToOnboardingIfNeeded();
    } catch (error) {
      if (!this.isExpectedUnauthenticatedError(error)) {
        this.logUnexpectedAuthError('Silent token refresh failed', error);
      } else {
        this.clearSession();
      }
    }
  }

  refreshTokenSilently(): Observable<AuthRefreshResult> {
    if (this.refreshRequest$) {
      return this.refreshRequest$;
    }

    this.refreshRequest$ = this.http.post<AuthRefreshResult>('/api/auth/refresh', {}).pipe(
      tap(({ expiresAt }) => this.scheduleRefresh(expiresAt)),
      switchMap((result) =>
        this.http.get<AuthenticatedUser | null>('/api/auth/me').pipe(
          tap((user) => {
            this.user.set(user);
            if (user) {
              this.refreshAccountTrackingCookiesBestEffort();
            }
          }),
          tap((user) => this.scheduleRefreshFromUser(user)),
          map(() => result),
        ),
      ),
      catchError((error) => {
        if (this.isExpectedUnauthenticatedError(error)) {
          this.clearSession();
        }

        return throwError(() => error);
      }),
      finalize(() => {
        this.refreshRequest$ = null;
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    return this.refreshRequest$;
  }

  evaluatePermissions(permissions: readonly Permission[]): Observable<string[]> {
    return this.http
      .post<{ permissions: string[] }>('/api/auth/permissions/evaluate', {
        permissions: [...new Set(permissions)],
      })
      .pipe(map((result) => result.permissions));
  }

  clearSession(): void {
    // A failed refresh already clears an anonymous session. Keep its shared attempt
    // so a subsequent guard cannot repeat the same restoration request.
    if (this.isAuthenticated()) {
      this.authenticationRecovery = null;
    }
    this.clearRefreshTimer();
    this.refreshExpiresAt = null;
    this.user.set(null);
    this.onboardingRedirectStarted = false;
  }

  private async runBeforeLogoutCleanups(): Promise<void> {
    await Promise.allSettled(
      [...this.beforeLogoutCleanups].map(async (cleanup) => {
        await cleanup();
      }),
    );
  }

  consumePostLogoutRedirect(): boolean {
    if (!isPlatformBrowser(this.platformId)) {
      return false;
    }

    if (!this.getSessionStorageItem(this.postLogoutRedirectStorageKey)) {
      return false;
    }

    this.removeSessionStorageItem(this.postLogoutRedirectStorageKey);
    return true;
  }

  private async loadCurrentUser(): Promise<boolean> {
    try {
      const user = await firstValueFrom(this.http.get<AuthenticatedUser | null>('/api/auth/me'));

      this.user.set(user);

      if (user) {
        this.removeSessionStorageItem(this.silentSsoAttemptStorageKey);
        this.removeSessionStorageItem(this.postLogoutRedirectStorageKey);
        this.refreshAccountTrackingCookiesBestEffort();
      }

      this.scheduleRefreshFromUser(user);

      return Boolean(user);
    } catch (error) {
      if (this.isHttpError(error)) {
        if (this.isExpectedUnauthenticatedError(error)) {
          this.user.set(null);
        } else {
          this.logUnexpectedAuthError('Failed to load current user', error);
        }

        return false;
      }

      this.logUnexpectedAuthError('Unexpected error while loading user', error);
      return false;
    }
  }

  /** A server refusal overrides stale local claims and client feature flags. */
  redirectToOnboarding(): void {
    if (isPlatformBrowser(this.platformId)) {
      this.startOnboardingRedirect(undefined, 'api');
    }
  }

  private redirectToOnboardingIfNeeded(returnTo?: string, sessionWasRestored = false): Promise<boolean> {
    this.onboardingCheck ??= this.checkOnboarding(returnTo, sessionWasRestored).finally(() => {
      this.onboardingCheck = null;
    });
    return this.onboardingCheck;
  }

  private async checkOnboarding(returnTo?: string, sessionWasRestored = false): Promise<boolean> {
    if (!isPlatformBrowser(this.platformId)) {
      return true;
    }
    if (this.onboardingRedirectStarted) {
      return false;
    }

    const user = this.user();

    if (!user || !this.isOnboardingEnforcementEnabled() || this.isUserOnboarded(user)) {
      this.removeSessionStorageItem(this.onboardingReturnStorageKey);
      this.removeSessionStorageItem(this.onboardingRefreshAttemptStorageKey);
      return true;
    }

    const currentUrl = this.getOnboardingReturnUrl(returnTo);
    // Refresh once even when storage is unavailable or the user returns to a
    // different URL. The Event Manager session may still contain the old claim.
    if (!sessionWasRestored) {
      this.setSessionStorageItem(this.onboardingRefreshAttemptStorageKey, 'true');

      try {
        await firstValueFrom(this.refreshTokenSilently().pipe(timeout({ first: 10_000 })));
      } catch (error) {
        if (!this.isExpectedUnauthenticatedError(error)) {
          this.logUnexpectedAuthError('Silent token refresh before onboarding failed', error);
        } else {
          this.clearSession();
        }
        throw error;
      }

      if (this.isUserOnboarded(this.user())) {
        this.removeSessionStorageItem(this.onboardingReturnStorageKey);
        this.removeSessionStorageItem(this.onboardingRefreshAttemptStorageKey);
        return this.isAuthenticated();
      }
    }

    this.startOnboardingRedirect(currentUrl, 'session');
    return false;
  }

  private startOnboardingRedirect(returnTo: string | undefined, source: 'session' | 'api'): void {
    if (this.onboardingRedirectStarted) {
      return;
    }
    this.onboardingRedirectStarted = true;
    const currentUrl = this.getOnboardingReturnUrl(returnTo);
    this.setSessionStorageItem(this.onboardingReturnStorageKey, currentUrl);
    this.removeSessionStorageItem(this.onboardingRefreshAttemptStorageKey);
    // Resolve lazily: analytics observes this service's identity and consent.
    try {
      this.injector.get(CacicAnalyticsService).trackEvent('onboarding_redirect', { source });
    } catch {
      // Optional analytics must never prevent required onboarding navigation.
    }
    window.location.assign(this.buildAccountOnboardingRedirectUrl(currentUrl));
  }

  private getOnboardingReturnUrl(returnTo?: string): string {
    const router = this.injector.get(Router, null);
    const navigation = router?.currentNavigation();
    const target = navigation?.extractedUrl ?? navigation?.initialUrl;
    const path = returnTo ?? (target && router ? router.serializeUrl(target) : undefined);
    if (!path) {
      return this.getCurrentAbsoluteUrl();
    }
    const url = new URL(this.resolveReturnTo(path), window.location.origin);
    return url.origin === window.location.origin ? url.toString() : this.getCurrentAbsoluteUrl();
  }

  private isUserOnboarded(user: AuthenticatedUser | null): boolean {
    if (!user) {
      return true;
    }

    const claimValue = user.claims?.['is_onboarded'];
    return claimValue === true || claimValue === 'true';
  }

  private scheduleRefresh(expiresAt: number): void {
    this.refreshExpiresAt = expiresAt;
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    this.clearRefreshTimer();

    const refreshDelayMs = Math.max(expiresAt - Date.now() - 60_000, 5_000);

    this.refreshTimerId = setTimeout(() => {
      this.refreshTokenSilently().subscribe({
        next: () => {
          void this.redirectToOnboardingIfNeeded(undefined, true).catch((error: unknown) => {
            this.logUnexpectedAuthError('Onboarding check after scheduled refresh failed', error);
          });
        },
        error: (error) => {
          if (!this.isExpectedUnauthenticatedError(error)) {
            this.logUnexpectedAuthError('Scheduled token refresh failed', error);
          } else {
            this.clearSession();
          }
        },
      });
    }, refreshDelayMs);
  }

  private scheduleRefreshFromUser(user: AuthenticatedUser | null): void {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    const expiresAtSeconds = user?.claims?.exp;
    if (typeof expiresAtSeconds !== 'number' || !Number.isFinite(expiresAtSeconds)) {
      return;
    }

    this.scheduleRefresh(expiresAtSeconds * 1000);
  }

  private buildLoginRedirectUrl(options?: LoginOptions): string {
    const origin = isPlatformBrowser(this.platformId) ? window.location.origin : this.request?.url;
    const url = new URL('/api/auth/login/redirect', origin);
    const returnTo = this.resolveReturnTo(options?.returnTo ?? this.getCurrentReturnPath());

    if (returnTo) {
      url.searchParams.set('returnTo', returnTo);
    }

    if (options?.prompt) {
      url.searchParams.set('prompt', options.prompt);
    }

    return `${url.pathname}${url.search}`;
  }

  private getCurrentReturnPath(): string {
    if (!isPlatformBrowser(this.platformId)) {
      const url = new URL(this.request?.url ?? this.document.baseURI);
      return `${url.pathname}${url.search}${url.hash}`;
    }
    const { pathname, search, hash } = window.location;
    return `${pathname}${search}${hash}`;
  }

  private resolveReturnTo(returnTo: string): string {
    if (!returnTo.startsWith('/') || returnTo.startsWith('//')) {
      return returnTo;
    }

    const basePath = this.getBasePath();
    const baseRoot = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;
    if (basePath === '/' || returnTo === baseRoot || returnTo === basePath || returnTo.startsWith(basePath)) {
      return returnTo;
    }

    const pathWithoutLeadingSlash = returnTo.slice(1);
    return `${basePath}${pathWithoutLeadingSlash}`;
  }

  private getBasePath(): string {
    try {
      const baseHref = this.document.querySelector('base')?.getAttribute('href') ?? '/';
      const origin = isPlatformBrowser(this.platformId) ? window.location.origin : this.request?.url;
      const basePath = new URL(baseHref, origin).pathname;
      return basePath.endsWith('/') ? basePath : `${basePath}/`;
    } catch {
      return '/';
    }
  }

  private getCurrentAbsoluteUrl(): string {
    const { href } = window.location;
    return href;
  }

  private hasSilentSsoFailureMarker(): boolean {
    if (!isPlatformBrowser(this.platformId)) {
      return false;
    }

    try {
      return new URL(window.location.href).searchParams.get('sso') === 'none';
    } catch {
      return false;
    }
  }

  private getPostLogoutRedirectUri(): string {
    return new URL(this.getBasePath(), window.location.origin).toString();
  }

  private buildAccountOnboardingRedirectUrl(returnTo: string): string {
    const url = new URL(this.accountLoginUrl);
    // Account Manager rejects fragments. Keep the full URL in this tab only.
    const destination = new URL(returnTo);
    destination.hash = '';
    url.searchParams.set('ru', destination.href);
    return url.toString();
  }

  private restoreOnboardingFragment(): void {
    const pending = this.getSessionStorageItem(this.onboardingReturnStorageKey);
    const { href, hash } = window.location;
    if (!hash && pending?.startsWith(`${href}#`)) {
      window.history.replaceState(window.history.state, '', pending);
    }
  }

  private refreshAccountTrackingCookiesBestEffort(): void {
    this.runAccountTrackingSyncBestEffort(() => this.accountPrivacy.refreshTrackingCookies());
  }

  private clearAccountTrackingCookiesBestEffort(): void {
    this.runAccountTrackingSyncBestEffort(() => this.accountPrivacy.clearTrackingCookies());
  }

  private completeLocalLogout(): void {
    this.clearSession();
    this.markPostLogoutRedirect();
    this.clearAccountTrackingCookiesBestEffort();
  }

  private readCookieExpiredLogoutFailure(error: unknown): CookieExpiredLogoutFailure | null {
    if (!this.isHttpError(error) || !error.error || typeof error.error !== 'object' || Array.isArray(error.error)) {
      return null;
    }

    const payload = error.error as Record<string, unknown>;
    if (payload['cookieExpired'] !== true) {
      return null;
    }

    return {
      logoutUrl: typeof payload['logoutUrl'] === 'string' ? payload['logoutUrl'] : undefined,
    };
  }

  private runAccountTrackingSyncBestEffort(createRequest: () => Observable<unknown>): void {
    try {
      createRequest()
        .pipe(
          timeout({ first: this.accountTrackingSyncTimeoutMs }),
          catchError(() => EMPTY),
        )
        .subscribe();
    } catch {
      return;
    }
  }

  private clearRefreshTimer(): void {
    if (this.refreshTimerId) {
      clearTimeout(this.refreshTimerId);
      this.refreshTimerId = null;
    }
  }

  private isHttpError(error: unknown): error is HttpErrorResponse {
    return error instanceof HttpErrorResponse;
  }

  private isExpectedUnauthenticatedError(error: unknown): error is HttpErrorResponse {
    if (!this.isHttpError(error) || (error.status !== 401 && error.status !== 403)) {
      return false;
    }

    return !error.url || error.url.includes('/api/auth/me') || error.url.includes('/api/auth/refresh');
  }

  private getSessionStorageItem(key: string): string | null {
    if (!isPlatformBrowser(this.platformId)) {
      return null;
    }

    try {
      return window.sessionStorage.getItem(key);
    } catch {
      return null;
    }
  }

  private setSessionStorageItem(key: string, value: string): void {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    try {
      window.sessionStorage.setItem(key, value);
    } catch {
      return;
    }
  }

  private removeSessionStorageItem(key: string): void {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    try {
      window.sessionStorage.removeItem(key);
    } catch {
      return;
    }
  }

  private markPostLogoutRedirect(): void {
    this.setSessionStorageItem(this.postLogoutRedirectStorageKey, 'true');
    this.setSessionStorageItem(this.silentSsoAttemptStorageKey, 'true');
  }

  private logUnexpectedAuthError(message: string, error: unknown): void {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    if (this.isHttpError(error)) {
      console.warn(message, {
        status: error.status,
        statusText: error.statusText,
        url: error.url,
        message: error.message,
      });
      return;
    }

    console.warn(message, error);
  }
}
