import { recoveryParams, ScheduleSwitchService } from '../../my-day/schedule-switch';
import { CacicProductAnalyticsService } from '@cacic-fct/shared-angular';
import { EventDetailTabs } from '../../shared/event-detail-tabs';
import { DatePipe, isPlatformBrowser, NgTemplateOutlet } from '@angular/common';
import { PLATFORM_ID, Component, DestroyRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type {
  EventFormTargetType,
  PublicEvent,
  PublicEventForm,
  PublicEventFormLink,
  PublicLecturerProfile,
  SubmitPublicEventFormResponseInput,
} from '@cacic-fct/event-manager-public-contracts';
import {
  AuthService,
  LivestreamEmbedComponent,
  MailtoService,
  MarkdownComponent,
  parseFormAnswersJson,
} from '@cacic-fct/shared-angular';
import { RouteErrorService } from '@cacic-fct/shared-angular/errors/routing';
import { DocumentSeoService } from '@cacic-fct/shared-seo-angular';
import { formatDateRange, getEventTypeLabel, isOnlineAttendanceRegistrationOpen } from '@cacic-fct/shared-utils';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { PageProgress } from '../../shared/page-progress';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { isAfter, isBefore, parseISO } from 'date-fns';
import {
  EMPTY,
  BehaviorSubject,
  Observable,
  auditTime,
  catchError,
  combineLatest,
  defer,
  distinctUntilChanged,
  finalize,
  forkJoin,
  map,
  merge,
  of,
  retry,
  startWith,
  switchMap,
  take,
  tap,
  timeout,
  timer,
} from 'rxjs';
import { EventApiService, EventPageData } from './event-api.service';
import { EventLocationMap } from './location-map';
import { EventSubscriptionRealtimeService } from './subscription-realtime.service';
import { EmojiService } from '../../shared/emoji.service';
import { NetworkStatusService } from '../../shared/network-status.service';
import { RateLimitError, createRateLimitCooldown } from '../../shared/rate-limit-error';
import { privateResourceErrorStatus } from '../../shared/route-error-handling';
import { PublicEventFormApiService } from '../../forms/event-form-api.service';
import { arePublicFormResultsReleased, isPublicFormLinkAvailable } from '../../forms/event-form-availability';
import { SubscriptionFormFlow } from '../../major-events/registration/standard/subscription-form-flow';
import {
  createSubscriptionFlowDraft,
  toSubscriptionFormAnswers,
  type SubscriptionFlowDraft,
  type SubscriptionFormAnswer,
  type SubscriptionFormContext,
} from '../../major-events/registration/standard/subscription-flow.models';
import {
  SubscriptionReviewDialog,
  type SubscriptionReviewDialogData,
  type SubscriptionReviewDialogResult,
} from '../../major-events/registration/standard/subscription-review-dialog';
import { resolveInternalReturnUrl } from '../../shared/internal-return-url';
import { PublicPrizeDrawApiService } from '../../prize-draws/prize-draw-api.service';
import { RealtimeInvalidationService } from '../../shared/realtime-invalidation.service';
import { MoreInfo } from '../../profile/attendance/more-info/more-info';
import { MajorEventParticipationSummary } from '../../shared/major-event-participation-summary';
import { EventDetailHeading } from '../../shared/event-detail-heading';
import {
  EVENT_INFORMATION_TIMEOUT_MS,
  EventInformationFallbackService,
} from '../../shared/event-information-fallback.service';
import { InterestToggle } from '../../interests/interest-toggle';

type EventPageState = { status: 'loading' } | { status: 'ready'; data: EventPageData };

type EventFormPageLink = {
  formId: string;
  linkId: string | null;
  name: string;
  targetType: EventFormTargetType;
  targetId: string;
  targetName: string;
  mode: 'answer' | 'results';
  displayOrder: number;
};

interface StandaloneSubscriptionFormFlow {
  events: PublicEvent[];
  forms: SubscriptionFormContext[];
  draft: SubscriptionFlowDraft;
}

const PUBLIC_APP_ORIGIN = 'https://eventos.cacic.com.br';
const PAGE_TITLE_SUFFIX = 'CACiC Eventos';
const DEFAULT_DESCRIPTION = 'Calendário de eventos dos estudantes da FCT-Unesp.';
const DEFAULT_OG_IMAGE = `${PUBLIC_APP_ORIGIN}/app/icons/ogp.png`;
const STRUCTURED_DATA_ID = 'event-page-structured-data';
const PRIZE_DRAW_INVALIDATION_WINDOW_MS = 100;
const PRIZE_DRAW_RECONNECT_BASE_DELAY_MS = 1000;
const PRIZE_DRAW_RECONNECT_MAX_DELAY_MS = 30_000;

type EventStructuredData = {
  '@context': 'https://schema.org';
  '@type': 'Event';
  name: string;
  description: string;
  startDate: string;
  endDate: string;
  url: string;
  image: string;
  organizer: {
    '@type': 'Organization';
    name: string;
    url: string;
  };
  location?: {
    '@type': 'Place';
    name: string;
    geo?: {
      '@type': 'GeoCoordinates';
      latitude: number;
      longitude: number;
    };
  };
  performer?: { '@type': 'Person'; name: string }[];
};

@Component({
  selector: 'app-event',
  imports: [
    MoreInfo,
    MajorEventParticipationSummary,
    EventDetailTabs,
    NgTemplateOutlet,
    EventDetailHeading,
    DatePipe,
    EventLocationMap,
    MatButtonModule,
    MatDialogModule,
    MatIconModule,
    MatListModule,
    MarkdownComponent,
    PageProgress,
    MatSnackBarModule,
    MatToolbarModule,
    MatTooltipModule,
    RouterLink,
    SubscriptionFormFlow,
    InterestToggle,
    LivestreamEmbedComponent,
  ],
  templateUrl: './event-page.html',
  styleUrl: './event-page.css',
})
export class Event {
  protected readonly workspace = viewChild(MoreInfo);
  private readonly productAnalytics = inject(CacicProductAnalyticsService);
  private readonly api = inject(EventApiService);
  private readonly informationFallback = inject(EventInformationFallbackService);
  private readonly authService = inject(AuthService);
  private readonly dialog = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly formsApi = inject(PublicEventFormApiService);
  private readonly prizeDrawsApi = inject(PublicPrizeDrawApiService);
  private readonly catalogRealtime = inject(RealtimeInvalidationService);
  private readonly route = inject(ActivatedRoute);
  readonly recovery = recoveryParams(this.route);
  private readonly switches = inject(ScheduleSwitchService);
  private readonly routeErrors = inject(RouteErrorService);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly networkStatus = inject(NetworkStatusService);
  private readonly realtime = inject(EventSubscriptionRealtimeService);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly mailto = inject(MailtoService);
  private readonly seo = inject(DocumentSeoService);
  private readonly standaloneSubscriptionCooldown = createRateLimitCooldown(this.destroyRef);

  private readonly isBrowser = isPlatformBrowser(this.platformId);
  private readonly currentTime = toSignal(
    this.isBrowser ? timer(0, 30_000).pipe(map(() => Date.now())) : of(Date.now()),
    { initialValue: Date.now() },
  );
  private readonly isRegistrationEventDetail = [
    'major-event/:majorEventId/subscription',
    'major-event/:majorEventId/ranked-subscription',
  ].includes(this.route.parent?.snapshot.routeConfig?.path ?? '');

  readonly emoji = inject(EmojiService);
  readonly isAuthenticated = this.authService.isAuthenticated;
  readonly isOnline = this.networkStatus.isOnline;
  readonly isSubscribing = signal(false);
  readonly isUnsubscribing = signal(false);
  readonly isConfirmingAttendance = signal(false);
  readonly subscriptionFormFlow = signal<StandaloneSubscriptionFormFlow | null>(null);
  readonly standaloneSubscriptionCooldownSeconds = this.standaloneSubscriptionCooldown.seconds;

  private readonly reloadCounter = signal(0);
  readonly participationRevision = computed(() => this.reloadCounter());
  readonly interestRevision = signal(0);
  private readonly realtimeAvailability = signal<{ eventId: string; hasAvailableSlots: boolean } | null>(null);
  private readonly cooldownEventId = signal<string | null>(null);
  private readonly imageLicenseAgreementQueryRequested = toSignal(
    this.route.queryParamMap.pipe(map((params) => params.get('requireImageLicenseAgreement') === 'true')),
    { initialValue: false },
  );
  private readonly tierEventAllowed = toSignal(
    this.route.queryParamMap.pipe(
      map((params) => (params.has('tierEventAllowed') ? params.get('tierEventAllowed') === 'true' : null)),
    ),
    { initialValue: null },
  );
  readonly unavailableInSelectedTier = computed(
    () => this.isRegistrationEventDetail && this.tierEventAllowed() === false,
  );
  private readonly imageLicenseAgreementFlowOpened = signal(false);
  private readonly subscriptionFlowDraft = signal<SubscriptionFlowDraft | null>(null);

  private readonly returnUrl = toSignal(
    this.route.queryParamMap.pipe(
      map((params) => resolveInternalReturnUrl(params.get('back') || params.get('returnUrl'), '/menu')),
    ),
    { initialValue: '/menu' },
  );
  private readonly previewToken = toSignal(
    this.route.paramMap.pipe(map((params) => params.get('previewToken') ?? '')),
    {
      initialValue: '',
    },
  );

  readonly eventState = toSignal(this.createEventState(), {
    initialValue: { status: 'loading' } satisfies EventPageState,
  });
  readonly availableFormLinks = toSignal(this.createAvailableFormLinks(), {
    initialValue: [] satisfies EventFormPageLink[],
  });
  readonly isPreview = computed(() => Boolean(this.previewToken()));
  readonly isEventFinished = computed(() => {
    const state = this.eventState();
    return state.status === 'ready' && parseISO(state.data.event.endDate).getTime() <= this.currentTime();
  });
  readonly hasPrizeDraws = signal(false);
  private readonly prizeDrawTargetId = computed(() => {
    const currentState = this.eventState();
    return currentState.status === 'ready' && !currentState.data.preview && this.isAuthenticated()
      ? currentState.data.event.id
      : null;
  });
  readonly calendarDownloadUrl = computed(() => {
    const currentState = this.eventState();
    if (currentState.status !== 'ready' || currentState.data.preview) {
      return null;
    }

    return `/api/calendar/events/${encodeURIComponent(currentState.data.event.id)}.ics`;
  });

  readonly backUrl = computed(() => this.returnUrl());
  readonly needsImageLicenseAgreement = computed(() => {
    const currentState = this.eventState();
    const subscription = currentState.status === 'ready' ? currentState.data.currentUserSubscription : null;
    return Boolean(
      currentState.status === 'ready' &&
        this.requiresImageLicenseAgreement(currentState.data) &&
        subscription &&
        subscription.imageLicenseAgreementAccepted !== true,
    );
  });

  private readonly sportsMatchRedirect = effect(() => {
    const currentState = this.eventState();
    if (currentState.status !== 'ready' || currentState.data.preview || this.isRegistrationEventDetail) {
      return;
    }

    const sportsMatchId = currentState.data.event.sportsMatch?.id;
    if (sportsMatchId) {
      void this.router.navigate(['/sports/match', sportsMatchId], {
        queryParams: { returnUrl: this.backUrl() },
        replaceUrl: true,
      });
    }
  });

  private readonly seoWatcher = effect((onCleanup) => {
    const currentState = this.eventState();
    if (currentState.status !== 'ready') {
      return;
    }

    this.updateSeo(currentState.data);
    onCleanup(() => this.resetSeo());
  });

  private readonly realtimeAvailabilityWatcher = effect((onCleanup) => {
    if (!this.isAuthenticated()) {
      return;
    }

    const currentState = this.eventState();
    if (currentState.status !== 'ready') {
      return;
    }

    const eventId = currentState.data.event.id;
    const subscription = this.realtime.watch(eventId).subscribe((availability) => {
      this.realtimeAvailability.set(availability);
    });

    onCleanup(() => subscription.unsubscribe());
  });

  private readonly prizeDrawAvailabilityWatcher = effect((onCleanup) => {
    const eventId = this.prizeDrawTargetId();
    if (!eventId) {
      this.hasPrizeDraws.set(false);
      return;
    }

    this.hasPrizeDraws.set(false);
    const subscription = this.prizeDrawsApi
      .availability({ eventIds: [eventId] })
      .pipe(
        catchError(() => of([])),
        take(1),
        switchMap((initialAvailability) => {
          const hasVisibleDraw = (availability: typeof initialAvailability) =>
            availability.some((item) => item.targetType === 'EVENT' && item.targetId === eventId && item.drawCount > 0);
          if (!this.isBrowser) {
            return of(initialAvailability);
          }

          const visibleDraw = new BehaviorSubject(hasVisibleDraw(initialAvailability));
          const targetInvalidations = visibleDraw.pipe(
            distinctUntilChanged(),
            switchMap((visible) =>
              visible
                ? defer(() => this.prizeDrawsApi.watch({ targetType: 'EVENT', targetId: eventId })).pipe(
                    retry({
                      delay: (_, retryCount) =>
                        timer(
                          Math.min(
                            PRIZE_DRAW_RECONNECT_BASE_DELAY_MS * 2 ** Math.min(retryCount - 1, 5),
                            PRIZE_DRAW_RECONNECT_MAX_DELAY_MS,
                          ),
                        ),
                    }),
                  )
                : EMPTY,
            ),
          );
          const invalidations = merge(this.catalogRealtime.watchCatalog(), targetInvalidations).pipe(
            auditTime(PRIZE_DRAW_INVALIDATION_WINDOW_MS),
            switchMap(() =>
              this.prizeDrawsApi.availability({ eventIds: [eventId] }).pipe(
                catchError(() => EMPTY),
                take(1),
              ),
            ),
            tap((availability) => visibleDraw.next(hasVisibleDraw(availability))),
            finalize(() => visibleDraw.complete()),
          );
          return merge(of(initialAvailability), invalidations);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((availability) => {
        if (this.prizeDrawTargetId() !== eventId) {
          return;
        }
        this.hasPrizeDraws.set(
          availability.some((item) => item.targetType === 'EVENT' && item.targetId === eventId && item.drawCount > 0),
        );
      });

    onCleanup(() => subscription.unsubscribe());
  });

  private readonly cooldownResetWatcher = effect(() => {
    const currentState = this.eventState();
    if (currentState.status !== 'ready') {
      this.standaloneSubscriptionCooldown.clear();
      return;
    }

    const eventId = currentState.data.event.id;
    if (this.cooldownEventId() !== eventId) {
      this.cooldownEventId.set(eventId);
      this.standaloneSubscriptionCooldown.clear();
      this.imageLicenseAgreementFlowOpened.set(false);
      this.subscriptionFormFlow.set(null);
      this.subscriptionFlowDraft.set(null);
    }
  });

  private readonly imageLicenseAgreementWatcher = effect(() => {
    const currentState = this.eventState();
    if (
      !this.imageLicenseAgreementQueryRequested() ||
      this.imageLicenseAgreementFlowOpened() ||
      !this.isBrowser ||
      !this.isAuthenticated() ||
      currentState.status !== 'ready' ||
      !this.needsImageLicenseAgreement()
    ) {
      return;
    }

    this.imageLicenseAgreementFlowOpened.set(true);
    this.subscribe(currentState.data);
  });

  goBack(): void {
    void this.router.navigateByUrl(this.backUrl());
  }

  async shareEvent(): Promise<void> {
    if (!this.isBrowser || !navigator.clipboard || this.isPreview()) {
      return;
    }
    const url = new URL(this.router.url, document.baseURI).toString().split('?')[0].split('#')[0];

    await navigator.clipboard.writeText(url);
    this.productAnalytics.record('event_share_link_copied');

    this.snackBar.open('Link copiado para a área de transferência.', 'OK', {
      duration: 3000,
    });
  }

  subscribe(data: EventPageData): void {
    if (!this.isBrowser) {
      return;
    }

    if (!this.isAuthenticated()) {
      this.login();
      return;
    }

    if (
      (!this.canSubscribe(data) && !this.canAcceptImageLicenseAgreement(data)) ||
      this.isSubscribing() ||
      this.standaloneSubscriptionCooldownSeconds() > 0
    ) {
      return;
    }

    this.isSubscribing.set(true);

    this.loadSubscriptionForms(data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (forms) => {
          this.isSubscribing.set(false);
          if (forms.contexts.length === 0 && !this.requiresImageLicenseAgreement(data)) {
            this.completeStandaloneSubscription(data, [], false);
            return;
          }

          const draft = createSubscriptionFlowDraft(
            forms.contexts,
            data.currentUserSubscription?.imageLicenseAgreementAccepted === true,
            this.subscriptionFlowDraft(),
          );
          this.subscriptionFlowDraft.set(draft);
          this.subscriptionFormFlow.set({
            events: forms.events,
            forms: forms.contexts,
            draft,
          });
        },
        error: (error: unknown) => {
          this.isSubscribing.set(false);
          this.showError(error);
        },
      });
  }

  returnToEvent(draft: SubscriptionFlowDraft): void {
    this.subscriptionFlowDraft.set(draft);
    this.subscriptionFormFlow.set(null);
  }

  reviewSubscription(draft: SubscriptionFlowDraft): void {
    const currentState = this.eventState();
    const flow = this.subscriptionFormFlow();
    if (currentState.status !== 'ready' || !flow) {
      return;
    }

    const nextFlow = { ...flow, draft };
    this.subscriptionFlowDraft.set(draft);
    this.subscriptionFormFlow.set(nextFlow);
    const dialogRef = this.dialog.open<
      SubscriptionReviewDialog,
      SubscriptionReviewDialogData,
      SubscriptionReviewDialogResult
    >(SubscriptionReviewDialog, {
      data: {
        ...(this.recovery() ? { recovery: true } : {}),
        event: currentState.data.event,
        events: nextFlow.events,
        forms: nextFlow.forms,
        draft,
        paymentTier: null,
        requireImageLicenseAgreement: this.requiresImageLicenseAgreement(currentState.data),
      },
      width: 'min(680px, 96vw)',
      maxHeight: '90vh',
    });

    dialogRef
      .afterClosed()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => {
        if (result?.confirmed) {
          this.completeStandaloneSubscription(
            currentState.data,
            toSubscriptionFormAnswers(nextFlow.forms, draft),
            draft.imageLicenseAgreementAccepted,
          );
        }
      });
  }

  private completeStandaloneSubscription(
    data: EventPageData,
    formAnswers: SubscriptionFormAnswer[],
    imageLicenseAgreementAccepted: boolean,
  ): void {
    if (this.isSubscribing() || this.standaloneSubscriptionCooldownSeconds() > 0) {
      return;
    }

    this.isSubscribing.set(true);
    const recovery = this.recovery();
    const request = recovery
      ? this.switches
          .reviewStandalone(recovery.fromEventId, data.event.id)
          .pipe(
            switchMap((review) =>
              this.api.subscribeToEvent(
                data.event.id,
                this.toSubmitFormResponses(formAnswers),
                imageLicenseAgreementAccepted,
                { fromEventId: recovery.fromEventId, reviewRevision: review.revision },
              ),
            ),
          )
      : formAnswers.length === 0 && !this.requiresImageLicenseAgreement(data)
        ? this.api.subscribeToEvent(data.event.id)
        : this.api.subscribeToEvent(
            data.event.id,
            this.toSubmitFormResponses(formAnswers),
            imageLicenseAgreementAccepted,
          );
    request
      .pipe(
        finalize(() => this.isSubscribing.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.subscriptionFormFlow.set(null);
          this.subscriptionFlowDraft.set(null);
          if (recovery) {
            this.switches.refreshSchedule();
            this.snackBar.open('Troca concluída.', 'OK', { duration: 3000 });
            void this.router.navigate(['/my-day'], { replaceUrl: true });
            return;
          }
          this.snackBar.open('Inscrição realizada.', 'OK', { duration: 3000 });
          if (this.imageLicenseAgreementQueryRequested()) {
            void this.router.navigate([], {
              relativeTo: this.route,
              queryParams: { requireImageLicenseAgreement: null },
              queryParamsHandling: 'merge',
              replaceUrl: true,
            });
          }
          this.reload();
        },
        error: (error: unknown) => this.showError(error),
      });
  }

  unsubscribe(data: EventPageData): void {
    if (
      !this.isBrowser ||
      !this.canUnsubscribe(data) ||
      this.isUnsubscribing() ||
      this.standaloneSubscriptionCooldownSeconds() > 0
    ) {
      return;
    }

    this.isUnsubscribing.set(true);

    this.api
      .unsubscribeFromEvent(data.event.id)
      .pipe(
        finalize(() => this.isUnsubscribing.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.snackBar.open('Inscrição cancelada.', 'OK', { duration: 3000 });
          this.reload();
        },
        error: (error: unknown) => this.showError(error),
      });
  }

  login(): void {
    if (!this.isBrowser) {
      return;
    }

    void this.authService.login({ returnTo: this.router.url });
  }

  confirmAttendance(data: EventPageData): void {
    if (!this.isBrowser) {
      return;
    }

    if (!this.isAuthenticated()) {
      this.login();
      return;
    }

    if (!this.canConfirmAttendance(data.event) || data.currentUserAttendance) {
      return;
    }

    void this.router.navigate(['/attendance/register', data.event.id], {
      queryParams: {
        returnUrl: this.router.url,
      },
    });
  }

  formRoute(link: EventFormPageLink): string[] {
    return ['/profile', 'forms', link.formId];
  }

  refreshInterestForms(): void {
    this.interestRevision.update((value) => value + 1);
  }

  formQueryParams(link: EventFormPageLink): { targetType: EventFormTargetType; targetId: string; linkId?: string } {
    return {
      targetType: link.targetType,
      targetId: link.targetId,
      ...(link.linkId ? { linkId: link.linkId } : {}),
    };
  }

  copyId(id: string): void {
    if (!this.isBrowser || !navigator.clipboard) {
      return;
    }

    void navigator.clipboard.writeText(id);

    this.snackBar.open('ID do evento copiado para a área de transferência.', 'OK', { duration: 3000 });
  }

  canSubscribe(data: EventPageData): boolean {
    if (data.preview || this.unavailableInSelectedTier()) {
      return false;
    }

    if (!this.hasStandaloneSubscription(data.event)) {
      return false;
    }

    const now = new Date();
    const event = data.event;
    const subscriptionStart = event.subscriptionStartDate ?? event.majorEvent?.subscriptionStartDate;
    const subscriptionEnd = event.subscriptionEndDate ?? event.majorEvent?.subscriptionEndDate;

    return (
      Boolean(event.allowSubscription) &&
      this.isOnline() &&
      !data.currentUserSubscription &&
      this.hasAvailableSlots(data) &&
      isAfter(parseISO(event.startDate), now) &&
      (!subscriptionStart || !isAfter(parseISO(subscriptionStart), now)) &&
      (!subscriptionEnd || !isBefore(parseISO(subscriptionEnd), now))
    );
  }

  canAcceptImageLicenseAgreement(data: EventPageData): boolean {
    return (
      !data.preview &&
      this.hasStandaloneSubscription(data.event) &&
      Boolean(data.currentUserSubscription) &&
      this.requiresImageLicenseAgreement(data) &&
      this.isOnline() &&
      isAfter(parseISO(data.event.startDate), new Date())
    );
  }

  requiresImageLicenseAgreement(data: EventPageData): boolean {
    return Boolean(
      data.event.eventGroupId
        ? data.event.eventGroup?.requiresImageLicenseAgreement
        : data.event.requiresImageLicenseAgreement,
    );
  }

  canUnsubscribe(data: EventPageData): boolean {
    return (
      !data.preview &&
      this.hasStandaloneSubscription(data.event) &&
      Boolean(data.currentUserSubscription) &&
      this.isOnline() &&
      isAfter(parseISO(data.event.startDate), new Date())
    );
  }

  canConfirmAttendance(event: PublicEvent): boolean {
    if (this.isPreview()) {
      return false;
    }

    return isOnlineAttendanceRegistrationOpen(event);
  }

  dateLine(event: PublicEvent): string {
    return formatDateRange(event.startDate, event.endDate);
  }

  eventTypeLabel(event: PublicEvent): string {
    return getEventTypeLabel(event.type);
  }

  creditLine(event: PublicEvent): string | null {
    if (!event.shouldIssueCertificate || !event.creditMinutes) {
      return null;
    }

    const hours = Math.floor(event.creditMinutes / 60);
    const minutes = event.creditMinutes % 60;

    if (minutes === 0) {
      return `${hours} ${hours === 1 ? 'hora' : 'horas'}`;
    }

    if (hours === 0) {
      return `${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}`;
    }

    const hourLabel = hours === 1 ? 'hora' : 'horas';
    const minuteLabel = minutes === 1 ? 'minuto' : 'minutos';
    return `${hours} ${hourLabel} e ${minutes} ${minuteLabel}`;
  }

  subscriptionStatusLine(data: EventPageData): string {
    if (this.unavailableInSelectedTier()) {
      return 'Este evento não está incluído na modalidade selecionada do grande evento.';
    }

    if (!this.hasStandaloneSubscription(data.event)) {
      return '';
    }

    if (data.preview) {
      return 'Pré-visualização: inscrições ficam desativadas neste link.';
    }

    if (data.currentUserSubscription) {
      if (this.canAcceptImageLicenseAgreement(data)) {
        return 'É necessário aceitar o contrato de licença de uso de imagem para continuar.';
      }

      return this.canUnsubscribe(data)
        ? 'Você pode cancelar sua inscrição até o início do evento.'
        : 'Inscrição confirmada.';
    }

    if (!data.event.allowSubscription) {
      return 'Inscrições indisponíveis.';
    }

    if (!this.isOnline()) {
      return 'Inscrições indisponíveis offline.';
    }

    if (!this.hasAvailableSlots(data)) {
      return 'Não há mais vagas.';
    }

    const now = new Date();
    const subscriptionStart = data.event.subscriptionStartDate ?? data.event.majorEvent?.subscriptionStartDate;
    const subscriptionEnd = data.event.subscriptionEndDate ?? data.event.majorEvent?.subscriptionEndDate;

    if (!isAfter(parseISO(data.event.startDate), now)) {
      return 'O evento já começou.';
    }

    if (subscriptionStart && isAfter(parseISO(subscriptionStart), now)) {
      return 'Inscrições ainda não abertas.';
    }

    if (subscriptionEnd && isBefore(parseISO(subscriptionEnd), now)) {
      return 'Inscrições encerradas.';
    }

    return 'Inscrições abertas.';
  }

  lecturerMailto(email: string): string {
    return this.mailto.compose({ to: email });
  }

  lecturerWhatsappUrl(lecturer: PublicLecturerProfile): string | null {
    if (!lecturer.whatsapp) {
      return null;
    }

    return `https://wa.me/${lecturer.whatsapp.replace(/\D/g, '')}`;
  }

  lecturerLinkedinUrl(lecturer: PublicLecturerProfile): string | null {
    if (!lecturer.linkedin || !/^[a-z0-9-]{1,100}$/i.test(lecturer.linkedin)) {
      return null;
    }

    return `https://linkedin.com/in/${encodeURIComponent(lecturer.linkedin)}`;
  }

  googlePictureUrl(url: string | null | undefined): string {
    return (url ?? '').replace(/([=/])s\d+(?=[-/=]|$)/, '$1s512');
  }

  private createEventState(): Observable<EventPageState> {
    let lastViewedEventId: string | undefined;
    return combineLatest([
      this.route.paramMap.pipe(
        map((params) => ({
          eventId: params.get('eventId') ?? params.get('eventID') ?? '',
          previewToken: params.get('previewToken') ?? '',
        })),
      ),
      toObservable(this.isAuthenticated),
      toObservable(this.reloadCounter),
    ]).pipe(
      switchMap(([routeParams, authenticated]) => {
        if (routeParams.previewToken) {
          return this.api.getPreviewEventPageData(routeParams.previewToken).pipe(
            timeout({ first: EVENT_INFORMATION_TIMEOUT_MS }),
            map(
              (data): EventPageState => ({
                status: 'ready',
                data,
              }),
            ),
            startWith({ status: 'loading' } satisfies EventPageState),
            catchError((error: unknown) => {
              void this.routeErrors.navigate(privateResourceErrorStatus(error));
              return of({ status: 'loading' } satisfies EventPageState);
            }),
          );
        }

        const eventId = routeParams.eventId;
        if (!eventId) {
          void this.routeErrors.navigate(404);
          return of({ status: 'loading' } satisfies EventPageState);
        }

        return this.api.getEventPageData(eventId, authenticated).pipe(
          timeout({ first: EVENT_INFORMATION_TIMEOUT_MS }),
          catchError((error: unknown) => this.informationFallback.eventPage(eventId, error)),
          map((data): EventPageState => {
            if (!data.preview && lastViewedEventId !== eventId) {
              lastViewedEventId = eventId;
              this.productAnalytics.record('event_detail_viewed');
            }
            return { status: 'ready', data };
          }),
          startWith({ status: 'loading' } satisfies EventPageState),
          catchError((error: unknown) => {
            void this.routeErrors.navigate(privateResourceErrorStatus(error));
            return of({ status: 'loading' } satisfies EventPageState);
          }),
        );
      }),
    );
  }

  private createAvailableFormLinks(): Observable<EventFormPageLink[]> {
    return combineLatest([
      toObservable(this.eventState),
      toObservable(this.isAuthenticated),
      toObservable(this.isOnline),
      toObservable(this.interestRevision),
    ]).pipe(
      switchMap(([currentState, authenticated, online]) => {
        if (currentState.status !== 'ready' || !authenticated || !online || currentState.data.preview) {
          return of([]);
        }

        return this.loadAvailableFormLinks(currentState.data);
      }),
    );
  }

  private reload(): void {
    this.reloadCounter.update((value) => value + 1);
  }

  private updateSeo(data: EventPageData): void {
    const { event } = data;
    const isPreview = Boolean(data.preview);
    const title = isPreview
      ? `Pré-visualização: ${event.name} - ${PAGE_TITLE_SUFFIX}`
      : `${event.name} - ${PAGE_TITLE_SUFFIX}`;
    const description = this.eventDescription(event);

    this.seo.setTitle(title);
    this.seo.setNameMeta('description', description);
    this.seo.setNameMeta('keywords', this.eventKeywords(event));
    this.seo.setPropertyMeta('og:type', 'website');
    this.seo.setPropertyMeta('og:locale', 'pt_BR');
    this.seo.setPropertyMeta('og:site_name', PAGE_TITLE_SUFFIX);
    this.seo.setPropertyMeta('og:title', title);
    this.seo.setPropertyMeta('og:description', description);
    this.seo.setPropertyMeta('og:image', DEFAULT_OG_IMAGE);
    this.seo.setNameMeta('twitter:card', 'summary_large_image');
    this.seo.setNameMeta('twitter:title', title);
    this.seo.setNameMeta('twitter:description', description);
    this.seo.setNameMeta('twitter:image', DEFAULT_OG_IMAGE);

    if (isPreview) {
      this.seo.setNameMeta('robots', 'noindex, nofollow, noarchive, nosnippet');
      this.seo.removePropertyMeta('og:url');
      this.seo.removeCanonicalUrl();
      this.seo.removeJsonLd(STRUCTURED_DATA_ID);
      return;
    }

    const canonicalUrl = `${PUBLIC_APP_ORIGIN}/app/event/${encodeURIComponent(event.id)}`;
    this.seo.setNameMeta('robots', 'index, follow, max-image-preview:large');
    this.seo.setPropertyMeta('og:url', canonicalUrl);
    this.seo.setCanonicalUrl(canonicalUrl);
    this.updateStructuredData(event, description, canonicalUrl);
  }

  private resetSeo(): void {
    this.seo.setTitle(PAGE_TITLE_SUFFIX);
    this.seo.setNameMeta('description', DEFAULT_DESCRIPTION);
    this.seo.setNameMeta(
      'keywords',
      'Calendário de eventos, FCT-Unesp, Unesp Presidente Prudente, Faculdade de Ciência e Tecnologia, Universidade Estadual Paulista Júlio de Mesquita Filho, CACiC, Centro Acadêmico de Ciência da Computação',
    );
    this.seo.setPropertyMeta('og:type', 'website');
    this.seo.setPropertyMeta('og:locale', 'pt_BR');
    this.seo.setPropertyMeta('og:site_name', PAGE_TITLE_SUFFIX);
    this.seo.setPropertyMeta('og:title', PAGE_TITLE_SUFFIX);
    this.seo.setPropertyMeta('og:description', DEFAULT_DESCRIPTION);
    this.seo.setPropertyMeta('og:image', DEFAULT_OG_IMAGE);
    this.seo.removePropertyMeta('og:url');
    this.seo.removeNameMeta('twitter:card');
    this.seo.removeNameMeta('twitter:title');
    this.seo.removeNameMeta('twitter:description');
    this.seo.removeNameMeta('twitter:image');
    this.seo.removeNameMeta('robots');
    this.seo.removeCanonicalUrl();
    this.seo.removeJsonLd(STRUCTURED_DATA_ID);
  }

  private eventDescription(event: PublicEvent): string {
    const summary = event.shortDescription || event.description;
    if (summary) {
      return this.normalizedText(summary, 160);
    }

    return this.normalizedText(
      `${event.name}. ${this.dateLine(event)}${event.locationDescription ? `. ${event.locationDescription}` : ''}`,
      160,
    );
  }

  private eventKeywords(event: PublicEvent): string {
    return [
      event.name,
      event.majorEvent?.name,
      event.eventGroup?.name,
      this.eventTypeLabel(event),
      'eventos FCT-Unesp',
      'CACiC',
    ]
      .filter((value): value is string => Boolean(value))
      .join(', ');
  }

  private normalizedText(value: string, maximumLength: number): string {
    const normalized = value.replace(/\s+/g, ' ').trim();
    if (normalized.length <= maximumLength) {
      return normalized;
    }

    return `${normalized.slice(0, maximumLength - 1).trimEnd()}…`;
  }

  private updateStructuredData(event: PublicEvent, description: string, canonicalUrl: string): void {
    const location = this.structuredLocation(event);
    const structuredData: EventStructuredData = {
      '@context': 'https://schema.org',
      '@type': 'Event',
      name: event.name,
      description,
      startDate: event.startDate,
      endDate: event.endDate,
      url: canonicalUrl,
      image: DEFAULT_OG_IMAGE,
      organizer: {
        '@type': 'Organization',
        name: 'CACiC',
        url: PUBLIC_APP_ORIGIN,
      },
      ...(location ? { location } : {}),
      ...(event.lecturers?.length
        ? { performer: event.lecturers.map((lecturer) => ({ '@type': 'Person' as const, name: lecturer.displayName })) }
        : {}),
    };
    this.seo.setJsonLd(STRUCTURED_DATA_ID, structuredData);
  }

  private structuredLocation(event: PublicEvent): EventStructuredData['location'] | undefined {
    const latitude = event.latitude;
    const longitude = event.longitude;
    const hasCoordinates = typeof latitude === 'number' && typeof longitude === 'number';
    if (!event.locationDescription && !hasCoordinates) {
      return undefined;
    }

    return {
      '@type': 'Place',
      name: event.locationDescription || 'FCT-Unesp',
      ...(hasCoordinates
        ? {
            geo: {
              '@type': 'GeoCoordinates' as const,
              latitude,
              longitude,
            },
          }
        : {}),
    };
  }

  private hasAvailableSlots(data: EventPageData): boolean {
    const realtimeAvailability = this.realtimeAvailability();

    if (realtimeAvailability?.eventId === data.event.id) {
      return realtimeAvailability.hasAvailableSlots;
    }

    return data.subscriptionSummary.hasAvailableSlots;
  }

  isStandaloneEvent(event: PublicEvent): boolean {
    return !event.majorEventId && !event.majorEvent && !event.eventGroupId && !event.eventGroup;
  }

  hasStandaloneSubscription(event: PublicEvent): boolean {
    return Boolean(event.allowSubscription) && !event.majorEventId && !event.eventGroup?.majorEventId;
  }

  private loadAvailableFormLinks(data: EventPageData): Observable<EventFormPageLink[]> {
    const target = {
      targetType: 'EVENT' as const,
      targetId: data.event.id,
      targetName: data.event.name,
    };

    return this.formsApi
      .listCurrentUserForms({
        targetType: target.targetType,
        eventId: target.targetId,
        majorEventId: null,
      })
      .pipe(
        map((forms) => {
          const seen = new Set<string>();
          return forms
            .flatMap((form) => this.toEventFormPageLinks(form, target))
            .filter((link) => {
              const key = `${link.formId}:${link.linkId ?? 'sem-vinculo'}:${link.targetType}:${link.targetId}`;
              if (seen.has(key)) {
                return false;
              }
              seen.add(key);
              return true;
            })
            .sort((left, right) => left.displayOrder - right.displayOrder || left.name.localeCompare(right.name));
        }),
        catchError(() => of([])),
      );
  }

  private toEventFormPageLinks(
    form: PublicEventForm,
    target: { targetType: EventFormTargetType; targetId: string; targetName: string },
  ): EventFormPageLink[] {
    return form.links.flatMap((link) => {
      if (
        link.targetType !== target.targetType ||
        (link.eventId ?? null) !== target.targetId ||
        link.majorEventId != null
      ) {
        return [];
      }

      const canAnswer = isPublicFormLinkAvailable(link);
      const resultsReleased = arePublicFormResultsReleased(form, link);
      if (!canAnswer && !resultsReleased) {
        return [];
      }

      return [
        {
          formId: form.id,
          linkId: link.id,
          name: form.name,
          targetType: target.targetType,
          targetId: target.targetId,
          targetName: target.targetName,
          mode: !canAnswer && resultsReleased ? 'results' : 'answer',
          displayOrder: link.displayOrder ?? Number.MAX_SAFE_INTEGER,
        },
      ];
    });
  }

  private loadSubscriptionForms(data: EventPageData) {
    return this.loadSubscriptionTargets(data).pipe(
      switchMap((targets) =>
        forkJoin(
          targets.map((target) =>
            this.formsApi
              .listCurrentUserForms({
                targetType: target.targetType,
                eventId: target.targetId,
                majorEventId: null,
                subscriptionFlowOnly: true,
              })
              .pipe(map((forms) => forms.flatMap((form) => this.toSubscriptionFormContexts(form, target)))),
          ),
        ).pipe(map((contexts) => ({ events: targets.map((target) => target.event), contexts: contexts.flat() }))),
      ),
      map(({ events, contexts }) => {
        const seen = new Set<string>();
        return {
          events,
          contexts: contexts
            .filter((form) => {
              const key = `${form.form.id}:${form.linkId ?? 'sem-vinculo'}:${form.targetType}:${form.targetId}`;
              if (seen.has(key)) {
                return false;
              }
              seen.add(key);
              return true;
            })
            .sort((left, right) => this.formDisplayOrder(left) - this.formDisplayOrder(right)),
        };
      }),
      switchMap(({ events, contexts }) =>
        contexts.length > 0
          ? forkJoin(contexts.map((form) => this.loadExistingFormAnswer(form))).pipe(
              map((loadedContexts) => ({ events, contexts: loadedContexts })),
            )
          : of({ events, contexts: [] satisfies SubscriptionFormContext[] }),
      ),
    );
  }

  private loadSubscriptionTargets(data: EventPageData) {
    const currentEventTarget = {
      targetType: 'EVENT' as const,
      targetId: data.event.id,
      targetName: data.event.name,
      event: data.event,
    };

    if (!data.event.eventGroupId) {
      return of([currentEventTarget]);
    }

    return this.api.listPublicEventGroupEvents(data.event.eventGroupId).pipe(
      map((events) => {
        const eligibleEvents = events.filter((event) => this.hasStandaloneSubscription(event));
        const targets = eligibleEvents.length > 0 ? eligibleEvents : [data.event];
        return targets.map((event) => ({
          targetType: 'EVENT' as const,
          targetId: event.id,
          targetName: event.name,
          event,
        }));
      }),
    );
  }

  private toSubscriptionFormContexts(
    form: PublicEventForm,
    target: { targetType: EventFormTargetType; targetId: string; targetName: string },
  ): SubscriptionFormContext[] {
    const links = form.links.filter((item) => this.isEligibleSubscriptionFlowLink(item, target));
    const matchingLinks = links.length > 0 ? links : [null];

    return matchingLinks.map((link) => ({
      form,
      targetType: target.targetType,
      targetId: target.targetId,
      targetName: target.targetName,
      linkId: link?.id ?? null,
      requiredInSubscriptionFlow: link?.requiredInSubscriptionFlow ?? false,
      initialAnswers: [],
      submitted: false,
      editable: true,
    }));
  }

  private loadExistingFormAnswer(form: SubscriptionFormContext) {
    return this.formsApi
      .getCurrentUserResponse({
        formId: form.form.id,
        linkId: form.linkId,
        targetType: form.targetType,
        eventId: form.targetId,
        majorEventId: null,
      })
      .pipe(
        map((response) => ({
          ...form,
          initialAnswers: parseFormAnswersJson(response?.answersJson),
          submitted: Boolean(response),
          editable: !response || form.form.responseMode === 'MULTIPLE_PER_TARGET' || form.form.allowResponseEdits,
        })),
      );
  }

  private formDisplayOrder(form: SubscriptionFormContext): number {
    return form.form.links.find((link) => link.id === form.linkId)?.displayOrder ?? Number.MAX_SAFE_INTEGER;
  }

  private isEligibleSubscriptionFlowLink(
    link: PublicEventFormLink,
    target: { targetType: EventFormTargetType; targetId: string },
  ): boolean {
    if (
      !link.insertInSubscriptionFlow ||
      link.targetType !== target.targetType ||
      (link.eventId ?? null) !== target.targetId ||
      link.majorEventId != null
    ) {
      return false;
    }

    const now = Date.now();
    const availableFrom = link.availableFrom ? Date.parse(link.availableFrom) : null;
    const availableUntil = link.availableUntil ? Date.parse(link.availableUntil) : null;
    return (
      (availableFrom === null || Number.isNaN(availableFrom) || availableFrom <= now) &&
      (availableUntil === null || Number.isNaN(availableUntil) || availableUntil > now)
    );
  }

  private toSubmitFormResponses(formAnswers: SubscriptionFormAnswer[]): SubmitPublicEventFormResponseInput[] {
    return formAnswers.map((answer) => ({
      formId: answer.formId,
      linkId: answer.linkId,
      targetType: 'EVENT',
      eventId: answer.targetId,
      answersJson: JSON.stringify(answer.answers),
    }));
  }

  private showError(error: unknown): void {
    if (error instanceof RateLimitError) {
      this.standaloneSubscriptionCooldown.start(error.retryAfterSeconds);
    }
    this.snackBar.open(error instanceof Error ? error.message : 'Não foi possível concluir.', 'OK', { duration: 5000 });
  }
}
