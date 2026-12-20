import { EventMaterialsComponent } from '@cacic-fct/shared-angular/event-preparation';
import { SubscriberInformation } from './subscriber-information';
import { isPlatformBrowser, NgTemplateOutlet } from '@angular/common';
import type {
  EventFormTargetType,
  EventTargetType,
  PublicEventForm,
  PublicPrizeDrawAvailability,
} from '@cacic-fct/event-manager-public-contracts';
import {
  Component,
  DestroyRef,
  PLATFORM_ID,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatIconModule } from '@angular/material/icon';
import { ScheduleSessionComponent } from '../../../my-day/schedule-session.component';
import { MatListModule } from '@angular/material/list';
import { PageProgress } from '../../../shared/page-progress';
import { ParticipationStatusIcons } from '../../../shared/participation-status-icons';
import { MatToolbarModule } from '@angular/material/toolbar';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService, MarkdownComponent } from '@cacic-fct/shared-angular';
import { RouteErrorService } from '@cacic-fct/shared-angular/errors/routing';
import { OfflineAttendanceDetail, PublicDataAccessService } from '@cacic-fct/public-indexed-db';
import {
  CertificateTarget,
  DetailViewModel,
  buildDetailViewModel,
  parseEventTargetType,
} from '@cacic-fct/shared-utils';
import {
  EMPTY,
  Observable,
  auditTime,
  catchError,
  combineLatest,
  defer,
  distinctUntilChanged,
  forkJoin,
  from,
  map,
  of,
  retry,
  scan,
  startWith,
  switchMap,
  timeout,
  timer,
  throwError,
} from 'rxjs';
import { NetworkStatusService } from '../../../shared/network-status.service';
import { AttendancesApiService } from '../attendances-api.service';
import { CertificateDialog, CertificateDialogData } from '../certificate-dialog/certificate-dialog';
import { EmojiService } from '../../../shared/emoji.service';
import { arePublicFormResultsReleased, isPublicFormLinkAvailable } from '../../../forms/event-form-availability';
import { PublicEventFormApiService } from '../../../forms/event-form-api.service';
import { PublicPrizeDrawApiService } from '../../../prize-draws/prize-draw-api.service';
import { TicketPurchaseOptionsSectionComponent } from '../../../major-events/payment/ticket-purchase-options-section.component';
import { privateResourceErrorStatus } from '../../../shared/route-error-handling';
import { EventDetailHeading } from '../../../shared/event-detail-heading';
import { EVENT_INFORMATION_TIMEOUT_MS } from '../../../shared/event-information-fallback.service';
import { certificateStatusCopy, type CertificateStatusCopy } from './certificate-status';

type DetailFormLink = {
  formId: string;
  name: string;
  targetType: EventFormTargetType;
  targetId: string;
  targetName: string;
  mode?: 'answer' | 'results';
};

type DetailState =
  | { status: 'loading' | 'empty' | 'error' }
  | { status: 'ready'; detail: DetailViewModel; formLinks: DetailFormLink[]; hasPrizeDraws: boolean };
type ReadyDetailState = Extract<DetailState, { status: 'ready' }>;
const INITIAL_DETAIL_LOAD: { state: DetailState; initialLoading: boolean } = {
  state: { status: 'loading' },
  initialLoading: true,
};
const PARTICIPATION_EXTRAS_TIMEOUT_MS = 5_000;

type PrizeDrawTargetType = 'EVENT' | 'EVENT_GROUP' | 'MAJOR_EVENT';

const PRIZE_DRAW_INVALIDATION_WINDOW_MS = 100;
const PRIZE_DRAW_RECONNECT_BASE_DELAY_MS = 1000;
const PRIZE_DRAW_RECONNECT_MAX_DELAY_MS = 30_000;

@Component({
  selector: 'app-more-info',
  imports: [
    EventDetailHeading,
    NgTemplateOutlet,
    MatExpansionModule,
    MatButtonModule,
    MatDialogModule,
    MatIconModule,
    MatListModule,
    ScheduleSessionComponent,
    PageProgress,
    ParticipationStatusIcons,
    MatToolbarModule,
    MarkdownComponent,
    SubscriberInformation,
    EventMaterialsComponent,
    RouterLink,
    TicketPurchaseOptionsSectionComponent,
  ],
  templateUrl: './more-info.html',
  styleUrl: './more-info.css',
})
export class MoreInfo {
  readonly embedded = input(false);
  readonly flatSections = input(false);
  readonly showEvents = input(true);
  readonly detailLoaded = output<DetailViewModel | null>();
  readonly informationRequested = toSignal(
    inject(ActivatedRoute).queryParamMap?.pipe(map((params) => params.has('informationRevision'))) ?? of(false),
    { initialValue: false },
  );
  readonly participationChange = output<boolean>();
  readonly targetType = input<EventTargetType | null>(null);
  readonly targetId = input<string | null>(null);
  readonly refreshKey = input(0);
  private readonly detailRefresh = signal(0);
  private readonly destroyRef = inject(DestroyRef);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly routeErrors = inject(RouteErrorService);
  private readonly api = inject(AttendancesApiService);
  private readonly auth = inject(AuthService);
  private readonly networkStatus = inject(NetworkStatusService);
  private readonly offlineData = inject(PublicDataAccessService);
  private readonly dialog = inject(MatDialog);
  private readonly formsApi = inject(PublicEventFormApiService);
  private readonly prizeDrawsApi = inject(PublicPrizeDrawApiService);
  readonly emoji = inject(EmojiService);

  private readonly detailRefreshes = combineLatest([toObservable(this.refreshKey), toObservable(this.detailRefresh)]);
  private readonly detailLoad = toSignal(
    combineLatest([this.route.paramMap, toObservable(this.targetType), toObservable(this.targetId)]).pipe(
      map(([params, targetType, targetId]) => ({
        type: targetType ?? parseEventTargetType(params.get('eventType')),
        id: targetId ?? params.get('eventId'),
      })),
      distinctUntilChanged((left, right) => left.type === right.type && left.id === right.id),
      switchMap(({ type, id }) =>
        this.detailRefreshes.pipe(
          switchMap(() => this.loadDetailState(type, id)),
          scan(
            (previous, state) => ({ state, initialLoading: previous.initialLoading && state.status === 'loading' }),
            INITIAL_DETAIL_LOAD,
          ),
          startWith(INITIAL_DETAIL_LOAD),
        ),
      ),
    ),
    { initialValue: INITIAL_DETAIL_LOAD },
  );
  private readonly detailStateSnapshot = computed(() => this.detailLoad().state);
  readonly initialDetailLoading = computed(() => this.detailLoad().initialLoading);
  private readonly participationWatcher = effect(() => {
    const state = this.detailStateSnapshot();
    if (state.status === 'ready' || state.status === 'empty') {
      this.participationChange.emit(state.status === 'ready');
      this.detailLoaded.emit(state.status === 'ready' ? state.detail : null);
    }
  });
  private readonly prizeDrawAvailability = signal<{ snapshot: ReadyDetailState; value: boolean } | null>(null);
  readonly detailState = computed(() => {
    const state = this.detailStateSnapshot();
    if (state.status !== 'ready') {
      return state;
    }

    const liveAvailability = this.prizeDrawAvailability();
    return {
      ...state,
      hasPrizeDraws: liveAvailability?.snapshot === state ? liveAvailability.value : state.hasPrizeDraws,
    };
  });
  private readonly guidance = viewChild(SubscriberInformation);
  private readonly materials = viewChildren(EventMaterialsComponent);
  private readonly tickets = viewChild(TicketPurchaseOptionsSectionComponent);
  protected readonly showMaterials = computed(() => {
    const materials = this.materials();
    return (
      materials.every((item) => !item.loading()) && materials.some((item) => item.original().length || item.loadError())
    );
  });
  readonly loading = computed(
    () =>
      this.detailState().status === 'loading' ||
      !!this.guidance()?.loading() ||
      this.materials().some((item) => item.loading()) ||
      this.tickets()?.state().status === 'loading',
  );
  protected readonly hasSubscription = computed(() => {
    const state = this.detailState();
    return state.status === 'ready' && state.detail.isSubscribed && state.detail.subscriptionStatus !== 'CANCELED';
  });
  protected readonly attendedEvents = computed(() => {
    const state = this.detailState();
    return state.status === 'ready'
      ? [...state.detail.events, ...state.detail.notSubscribedEvents].filter((item) => item.attendanceAt)
      : [];
  });
  protected readonly participationEvents = computed(() => {
    const state = this.detailState();
    return state.status === 'ready' ? (this.hasSubscription() ? state.detail.events : this.attendedEvents()) : [];
  });
  private readonly prizeDrawTargetType = computed<PrizeDrawTargetType | null>(() => {
    const state = this.detailStateSnapshot();
    if (state.status !== 'ready') {
      return null;
    }

    return {
      event: 'EVENT',
      'event-group': 'EVENT_GROUP',
      'major-event': 'MAJOR_EVENT',
    }[state.detail.targetType] as PrizeDrawTargetType;
  });
  private readonly prizeDrawTargetId = computed(() => {
    const state = this.detailStateSnapshot();
    return state.status === 'ready' ? state.detail.targetId : null;
  });

  private readonly prizeDrawAvailabilityWatcher = effect((onCleanup) => {
    const targetType = this.prizeDrawTargetType();
    const targetId = this.prizeDrawTargetId();
    if (!targetType || !targetId || !this.networkStatus.isOnline()) {
      return;
    }

    const target = { targetType, targetId };
    const invalidations = isPlatformBrowser(this.platformId)
      ? defer(() => this.prizeDrawsApi.watch(target)).pipe(
          auditTime(PRIZE_DRAW_INVALIDATION_WINDOW_MS),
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
      : EMPTY;
    const subscription = invalidations
      .pipe(
        switchMap(() =>
          this.prizeDrawsApi
            .availability(this.prizeDrawAvailabilityInput(target))
            .pipe(catchError((): Observable<PublicPrizeDrawAvailability[]> => EMPTY)),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((availability) => {
        const state = this.detailStateSnapshot();
        if (
          state.status !== 'ready' ||
          state.detail.targetType !== this.detailTargetType(targetType) ||
          state.detail.targetId !== targetId
        ) {
          return;
        }

        this.prizeDrawAvailability.set({
          snapshot: state,
          value: availability.some((item) => item.drawCount > 0),
        });
      });

    onCleanup(() => subscription.unsubscribe());
  });

  private readonly certificateRefresh = signal(0);
  readonly certificateState = toSignal(
    combineLatest([
      toObservable(this.detailStateSnapshot),
      toObservable(this.certificateRefresh),
      toObservable(this.networkStatus.isOnline),
    ]).pipe(
      switchMap(([state, , online]) => {
        if (state.status !== 'ready') return of({ status: 'loading' } as const);
        if (!online) return of({ status: 'offline' } as const);
        const scope = { event: 'EVENT', 'event-group': 'EVENT_GROUP', 'major-event': 'MAJOR_EVENT' } as const;
        return forkJoin({
          certificates: this.api.getCurrentUserCertificatesForTargets(this.certificateTargets(state.detail)),
          participation: this.api
            .getCertificateParticipation(scope[state.detail.targetType], state.detail.targetId)
            .pipe(catchError(() => of(null))),
        }).pipe(
          timeout({ first: EVENT_INFORMATION_TIMEOUT_MS }),
          map((result) => ({ status: 'ready', ...result }) as const),
          catchError(() => of({ status: 'error' } as const)),
          startWith({ status: 'loading' } as const),
        );
      }),
    ),
    { initialValue: { status: 'loading' } as const },
  );

  readonly issuedCertificates = computed(() => {
    const state = this.certificateState();
    return state.status === 'ready' ? state.certificates : [];
  });

  readonly certificateSummary = computed<CertificateStatusCopy>(() => {
    const state = this.certificateState();
    if (state.status === 'offline')
      return {
        title: 'Consulta indisponível sem internet',
        icon: 'cloud_off',
        description: 'Conecte-se à internet para conferir suas presenças e seus certificados atualizados.',
      };
    if (state.status === 'loading')
      return {
        title: 'Consultando seu certificado…',
        icon: 'workspace_premium',
        description: '',
      };
    if (state.status === 'ready' && state.certificates.length > 0)
      return {
        title: state.certificates.length === 1 ? 'Certificado disponível' : 'Certificados disponíveis',
        icon: 'workspace_premium',
        description: '',
      };
    if (state.status === 'error' || !state.participation)
      return {
        title: 'Não foi possível consultar',
        icon: 'cloud_off',
        description: 'Tente novamente para conferir a situação do seu certificado.',
      };
    return certificateStatusCopy(state.participation);
  });

  readonly certificateNeedsRetry = computed(() => {
    const state = this.certificateState();
    return (
      state.status === 'error' || (state.status === 'ready' && !state.participation && state.certificates.length === 0)
    );
  });

  retryCertificates(): void {
    this.certificateRefresh.update((value) => value + 1);
  }

  private certificateTargets(detail: DetailViewModel): CertificateTarget[] {
    const scope = { event: 'EVENT', 'event-group': 'EVENT_GROUP', 'major-event': 'MAJOR_EVENT' } as const;
    const targets: CertificateTarget[] = [
      { scope: scope[detail.targetType], targetId: detail.targetId },
      ...detail.certificateTargets,
      ...[...detail.events, ...detail.notSubscribedEvents].flatMap(({ event }): CertificateTarget[] => [
        { scope: 'EVENT', targetId: event.id },
        ...(event.eventGroupId ? [{ scope: 'EVENT_GROUP' as const, targetId: event.eventGroupId }] : []),
      ]),
    ];
    const unique = new Map(targets.map((target) => [`${target.scope}:${target.targetId}`, target]));
    return [...unique.values()];
  }

  openCertificates(detail: DetailViewModel): void {
    const state = this.certificateState();
    if (state.status !== 'ready' || state.certificates.length === 0) return;
    this.dialog.open<CertificateDialog, CertificateDialogData>(CertificateDialog, {
      data: {
        title: detail.title,
        certificates: [...state.certificates],
      },
      width: 'min(560px, calc(100vw - 32px))',
    });
  }

  retryParticipation(): void {
    this.detailRefresh.update((revision) => revision + 1);
  }

  eventRoute(eventId: string): string[] {
    return ['/event', eventId];
  }

  eventRouteQueryParams(): { returnUrl: string } {
    return { returnUrl: this.router.url };
  }

  paymentRoute(detail: DetailViewModel): string[] {
    return ['/major-event', detail.targetId, 'payment'];
  }

  sportsPanelRoute(detail: DetailViewModel): string[] {
    return ['/tournament', detail.sportsTournamentId ?? ''];
  }

  representativeTeamRoute(teamId: string): string[] {
    return ['/sports', 'team', teamId];
  }

  organizerInfoRoute(detail: DetailViewModel): string[] {
    return ['/profile', 'attendances', detail.targetType, detail.targetId, 'organizer'];
  }

  prizeDrawRoute(detail: DetailViewModel): string[] {
    return ['/draws', detail.targetType, detail.targetId];
  }

  statusIcon(detail: DetailViewModel): string {
    if (detail.statusLabel === 'Certificado emitido') {
      return 'workspace_premium';
    }

    if (detail.statusLabel === 'Presença registrada' || detail.statusLabel?.startsWith('Presente')) {
      return 'how_to_reg';
    }

    if (detail.targetType === 'major-event' && detail.subscriptionStatus && detail.subscriptionStatus !== 'CONFIRMED') {
      return 'receipt_long';
    }

    if (detail.statusLabel === 'Ministrante') {
      return 'record_voice_over';
    }

    return 'event_available';
  }

  formRoute(link: DetailFormLink): string[] {
    return ['/profile', 'forms', link.formId];
  }

  formQueryParams(link: DetailFormLink): { targetType: EventFormTargetType; targetId: string } {
    return {
      targetType: link.targetType,
      targetId: link.targetId,
    };
  }

  canUploadMajorEventReceipt(detail: DetailViewModel): boolean {
    return (
      detail.targetType === 'major-event' &&
      detail.subscriptionStatus !== undefined &&
      detail.subscriptionStatus !== null &&
      detail.subscriptionStatus !== 'CONFIRMED'
    );
  }

  majorEventEventsHeading(): string {
    return this.hasSubscription() ? 'Eventos inscritos' : 'Eventos com presença registrada';
  }

  private loadDetailState(eventType: EventTargetType | null, targetId: string | null): Observable<DetailState> {
    const eventId = targetId?.trim();

    if (!eventType || !eventId) {
      void this.routeErrors.navigate(404);
      return of({ status: 'loading' } satisfies DetailState);
    }

    return this.loadDetail(eventType, eventId).pipe(
      switchMap((detail) => {
        if (!detail) {
          if (this.embedded()) {
            return of({ status: 'empty' } satisfies DetailState);
          }
          void this.routeErrors.navigate(404);
          return of({ status: 'loading' } satisfies DetailState);
        }

        const targetType = {
          event: 'EVENT',
          'event-group': 'EVENT_GROUP',
          'major-event': 'MAJOR_EVENT',
        }[detail.targetType] as 'EVENT' | 'EVENT_GROUP' | 'MAJOR_EVENT';
        return forkJoin({
          formLinks: this.loadFormLinks(detail),
          availability: this.networkStatus.isOnline()
            ? this.prizeDrawsApi
                .availability({
                  eventIds: targetType === 'EVENT' ? [detail.targetId] : undefined,
                  eventGroupIds: targetType === 'EVENT_GROUP' ? [detail.targetId] : undefined,
                  majorEventIds: targetType === 'MAJOR_EVENT' ? [detail.targetId] : undefined,
                })
                .pipe(
                  timeout({ first: PARTICIPATION_EXTRAS_TIMEOUT_MS }),
                  catchError(() => of([])),
                )
            : of([]),
        }).pipe(
          map(
            ({ formLinks, availability }) =>
              ({
                status: 'ready',
                detail,
                formLinks,
                hasPrizeDraws: availability.some((item) => item.drawCount > 0),
              }) satisfies DetailState,
          ),
        );
      }),
      startWith({ status: 'loading' } satisfies DetailState),
      catchError((error: unknown) => {
        if (this.embedded()) {
          return of({ status: 'error' } satisfies DetailState);
        }
        void this.routeErrors.navigate(privateResourceErrorStatus(error));
        return of({ status: 'loading' } satisfies DetailState);
      }),
    );
  }

  private prizeDrawAvailabilityInput(target: { targetType: PrizeDrawTargetType; targetId: string }): {
    eventIds?: string[];
    eventGroupIds?: string[];
    majorEventIds?: string[];
  } {
    return {
      eventIds: target.targetType === 'EVENT' ? [target.targetId] : undefined,
      eventGroupIds: target.targetType === 'EVENT_GROUP' ? [target.targetId] : undefined,
      majorEventIds: target.targetType === 'MAJOR_EVENT' ? [target.targetId] : undefined,
    };
  }

  private detailTargetType(targetType: PrizeDrawTargetType): EventTargetType {
    return {
      EVENT: 'event',
      EVENT_GROUP: 'event-group',
      MAJOR_EVENT: 'major-event',
    }[targetType] as EventTargetType;
  }

  private loadDetail(eventType: EventTargetType, eventId: string): Observable<DetailViewModel | null> {
    if (!this.networkStatus.isOnline()) {
      return from(this.loadOfflineDetail(eventType, eventId));
    }

    const userId = this.auth.user()?.sub;

    if (!userId) {
      void this.offlineData.purgeUserData();
      return of(null);
    }

    switch (eventType) {
      case 'event':
        return this.api.getEventDetails(eventId).pipe(
          timeout({ first: EVENT_INFORMATION_TIMEOUT_MS }),
          switchMap((details) =>
            from(this.offlineData.replaceAttendanceDetail(userId, eventId, { eventType, details })).pipe(
              catchError(() => of(undefined)),
              map(() => buildDetailViewModel({ eventType, details })),
            ),
          ),
          catchError((error: unknown) =>
            from(this.loadOfflineDetail(eventType, eventId)).pipe(
              switchMap((saved) => (saved ? of(saved) : throwError(() => error))),
            ),
          ),
        );
      case 'event-group':
        return this.api.getEventGroupDetails(eventId).pipe(
          timeout({ first: EVENT_INFORMATION_TIMEOUT_MS }),
          switchMap((details) =>
            from(this.offlineData.replaceAttendanceDetail(userId, eventId, { eventType, details })).pipe(
              catchError(() => of(undefined)),
              map(() => buildDetailViewModel({ eventType, details })),
            ),
          ),
          catchError((error: unknown) =>
            from(this.loadOfflineDetail(eventType, eventId)).pipe(
              switchMap((saved) => (saved ? of(saved) : throwError(() => error))),
            ),
          ),
        );
      case 'major-event':
        return this.api.getMajorEventDetails(eventId).pipe(
          timeout({ first: EVENT_INFORMATION_TIMEOUT_MS }),
          switchMap((details) =>
            from(this.offlineData.replaceAttendanceDetail(userId, eventId, { eventType, details })).pipe(
              catchError(() => of(undefined)),
              map(() => buildDetailViewModel({ eventType, details })),
            ),
          ),
          catchError((error: unknown) =>
            from(this.loadOfflineDetail(eventType, eventId)).pipe(
              switchMap((saved) => (saved ? of(saved) : throwError(() => error))),
            ),
          ),
        );
    }
  }

  private async loadOfflineDetail(eventType: EventTargetType, eventId: string): Promise<DetailViewModel | null> {
    const userId = this.auth.user()?.sub ?? (await this.offlineData.getLatestUserSnapshot())?.userId;
    const cachedDetail = userId ? await this.offlineData.getAttendanceDetail(userId, eventType, eventId) : null;

    return cachedDetail ? this.buildCachedDetail(cachedDetail) : null;
  }

  private loadFormLinks(detail: DetailViewModel): Observable<DetailFormLink[]> {
    if (!this.networkStatus.isOnline()) {
      return of([]);
    }

    const targets: DetailFormLink[] = [];
    if (detail.targetType === 'event') {
      targets.push({
        formId: '',
        name: '',
        targetType: 'EVENT',
        targetId: detail.targetId,
        targetName: detail.title,
      });
    } else if (detail.targetType === 'major-event') {
      targets.push({
        formId: '',
        name: '',
        targetType: 'MAJOR_EVENT',
        targetId: detail.targetId,
        targetName: detail.title,
      });
      for (const item of detail.events) {
        targets.push({
          formId: '',
          name: '',
          targetType: 'EVENT',
          targetId: item.event.id,
          targetName: item.event.name,
        });
      }
    } else {
      for (const item of detail.events) {
        targets.push({
          formId: '',
          name: '',
          targetType: 'EVENT',
          targetId: item.event.id,
          targetName: item.event.name,
        });
      }
    }

    if (targets.length === 0) {
      return of([]);
    }

    return forkJoin(targets.map((target) => this.loadTargetFormLinks(target))).pipe(
      map((groups) => {
        const seen = new Set<string>();
        return groups.flat().filter((link) => {
          const key = `${link.formId}:${link.targetType}:${link.targetId}`;
          if (seen.has(key)) {
            return false;
          }
          seen.add(key);
          return true;
        });
      }),
    );
  }

  private loadTargetFormLinks(target: DetailFormLink): Observable<DetailFormLink[]> {
    return this.formsApi
      .listCurrentUserForms({
        targetType: target.targetType,
        eventId: target.targetType === 'EVENT' ? target.targetId : null,
        majorEventId: target.targetType === 'MAJOR_EVENT' ? target.targetId : null,
      })
      .pipe(
        timeout({ first: PARTICIPATION_EXTRAS_TIMEOUT_MS }),
        map((forms) =>
          forms.flatMap((form) => {
            const link = this.findFormTargetLink(form, target);
            return link ? [this.toDetailFormLink(form, target, link)] : [];
          }),
        ),
        catchError(() => of([])),
      );
  }

  private toDetailFormLink(
    form: PublicEventForm,
    target: DetailFormLink,
    link: PublicEventForm['links'][number],
  ): DetailFormLink {
    const canAnswer = isPublicFormLinkAvailable(link);
    const resultsReleased = arePublicFormResultsReleased(form, link);
    return {
      formId: form.id,
      name: form.name,
      targetType: target.targetType,
      targetId: target.targetId,
      targetName: target.targetName,
      mode: !canAnswer && resultsReleased ? 'results' : 'answer',
    };
  }

  private findFormTargetLink(form: PublicEventForm, target: DetailFormLink): PublicEventForm['links'][number] | null {
    return (
      form.links.find(
        (link) =>
          link.targetType === target.targetType &&
          (link.eventId ?? null) === (target.targetType === 'EVENT' ? target.targetId : null) &&
          (link.majorEventId ?? null) === (target.targetType === 'MAJOR_EVENT' ? target.targetId : null),
      ) ?? null
    );
  }

  private buildCachedDetail(cachedDetail: OfflineAttendanceDetail): DetailViewModel | null {
    switch (cachedDetail.eventType) {
      case 'event':
        return buildDetailViewModel(cachedDetail);
      case 'event-group':
        return buildDetailViewModel(cachedDetail);
      case 'major-event':
        return buildDetailViewModel(cachedDetail);
    }
  }
}
