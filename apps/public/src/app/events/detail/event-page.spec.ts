import '../../testing/observer-mocks';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Event } from './event-page';
import { MoreInfo } from '../../profile/attendance/more-info/more-info';
import { ParticipationWorkspaceStub } from '../../testing/participation-workspace.stub';
import { createPublicEventGroup } from '@cacic-fct/event-manager-public-testing';
import { ActivatedRoute, convertToParamMap, Router, Params } from '@angular/router';
import { signal } from '@angular/core';
import { InterestApiService } from '../../interests/interest-api.service';
import { MatDialog } from '@angular/material/dialog';
import type { PublicEventForm, PublicEventFormResponse } from '@cacic-fct/event-manager-public-contracts';
import { AuthService } from '@cacic-fct/shared-angular';
import { RouteErrorService } from '@cacic-fct/shared-angular/errors';
import { NEVER, Subject, of, throwError } from 'rxjs';
import { EventApiService, type EventPageData } from './event-api.service';
import { PublicEventFormApiService } from '../../forms/event-form-api.service';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { subscriptionFormKey } from '../../major-events/registration/standard/subscription-flow.models';
import { SubscriptionReviewDialog } from '../../major-events/registration/standard/subscription-review-dialog';
import { PublicPrizeDrawApiService } from '../../prize-draws/prize-draw-api.service';
import { waitForDrawRefresh } from '../../testing/prize-draw-test-helpers';
import { RealtimeInvalidationService } from '../../shared/realtime-invalidation.service';
import { ForbiddenGraphqlError } from '../../shared/rate-limit-error';

interface EventComponentFixtureOptions {
  authenticated?: boolean;
  eventPageData?: EventPageData;
  eventApi?: Partial<EventApiService>;
  formsApi?: Partial<PublicEventFormApiService>;
  prizeDrawsApi?: Partial<PublicPrizeDrawApiService>;
  realtimeInvalidations?: Partial<RealtimeInvalidationService>;
  dialog?: Partial<MatDialog>;
  routeParams?: Params;
  parentRoutePath?: string;
  routeErrors?: Partial<RouteErrorService>;
}

async function createEventComponentFixture(
  queryParamMap: Params = {},
  options: EventComponentFixtureOptions = {},
): Promise<ComponentFixture<Event>> {
  const eventPageData = options.eventPageData ?? defaultEventPageData();
  const dialog = {
    open: vi.fn(() => ({
      afterClosed: () => of({ confirmed: false }),
    })),
    ...options.dialog,
  };
  TestBed.overrideComponent(Event, { remove: { imports: [MoreInfo] }, add: { imports: [ParticipationWorkspaceStub] } });
  TestBed.configureTestingModule({
    imports: [Event],
    providers: [
      provideNoopAnimations(),
      provideHttpClient(),
      provideHttpClientTesting(),
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: of(convertToParamMap({ eventId: 'event-1', ...options.routeParams })),
          queryParamMap: of(convertToParamMap(queryParamMap)),
          parent: options.parentRoutePath ? { snapshot: { routeConfig: { path: options.parentRoutePath } } } : null,
        },
      },
      {
        provide: AuthService,
        useValue: {
          isAuthenticated: signal(options.authenticated ?? false),
          user: () => null,
          login: vi.fn(),
        },
      },
      {
        provide: EventApiService,
        useValue: {
          getEventPageData: () => of(eventPageData),
          subscribeToEvent: vi.fn(() => of({ id: 'event-1' })),
          confirmAttendance: vi.fn(),
          ...options.eventApi,
        },
      },
      {
        provide: PublicEventFormApiService,
        useValue: {
          listCurrentUserForms: vi.fn(() => of([])),
          getCurrentUserResponse: vi.fn(() => of(null)),
          ...options.formsApi,
        },
      },
      {
        provide: PublicPrizeDrawApiService,
        useValue: {
          availability: vi.fn(() => of([])),
          watch: vi.fn(() => NEVER),
          ...options.prizeDrawsApi,
        },
      },
      {
        provide: RealtimeInvalidationService,
        useValue: {
          watchCatalog: vi.fn(() => NEVER),
          ...options.realtimeInvalidations,
        },
      },
      {
        provide: Router,
        useValue: {
          url: '/event/event-1',
          navigate: vi.fn(),
          navigateByUrl: vi.fn(),
        },
      },
      {
        provide: RouteErrorService,
        useValue: options.routeErrors ?? { navigate: vi.fn(() => Promise.resolve(true)) },
      },
    ],
  });
  TestBed.overrideProvider(MatDialog, { useValue: dialog });
  await TestBed.compileComponents();
  const fixture = TestBed.createComponent(Event);
  return fixture;
}

function defaultEventPageData(overrides: Partial<EventPageData> = {}): EventPageData {
  const event = {
    id: 'event-1',
    name: 'Evento teste',
    creditMinutes: 60,
    startDate: '2026-05-03T10:00:00.000Z',
    endDate: '2026-05-03T11:00:00.000Z',
    emoji: '🎓',
    type: 'OTHER' as const,
    description: null,
    shortDescription: null,
    latitude: null,
    longitude: null,
    locationDescription: null,
    allowSubscription: false,
    requiresImageLicenseAgreement: false,
    subscriptionStartDate: null,
    subscriptionEndDate: null,
    slots: null,
    shouldIssueCertificate: true,
    shouldCollectAttendance: false,
    isOnlineAttendanceAllowed: false,
    onlineAttendanceStartDate: null,
    onlineAttendanceEndDate: null,
    isPubliclyListed: true,
    youtubeCode: null,
    twitchChannel: null,
    buttonText: null,
    buttonLink: null,
    majorEventId: null,
    eventGroupId: null,
    majorEvent: null,
    eventGroup: null,
    lecturers: [
      {
        id: 'lecturer-profile-1',
        displayName: 'Ada Lovelace',
        biography: 'Pioneira em computação.',
        publishGoogleUserPicture: false,
        googleUserPicture: null,
        email: 'ada@example.com',
        whatsapp: '+5518999999999',
        linkedin: 'ada-lovelace',
      },
    ],
  };

  return {
    event,
    subscriptionSummary: {
      eventId: 'event-1',
      hasAvailableSlots: true,
      availableSlots: 2,
      projectedQueuePosition: 1,
    },
    weather: null,
    currentUserSubscription: null,
    currentUserAttendance: null,
    ...overrides,
  };
}

function subscriptionFormFixture(): PublicEventForm {
  return {
    id: 'form-1',
    name: 'Pesquisa de camiseta',
    description: null,
    descriptionImages: [],
    elementsJson: JSON.stringify([
      {
        id: 'shirt-size',
        type: 'singleChoice',
        title: 'Tamanho da camiseta',
        required: true,
        options: [{ id: 'm', label: 'M' }],
      },
    ]),
    sigilo: 'SECRET',
    responseMode: 'ONE_PER_TARGET',
    resultsPublic: false,
    resultsLive: false,
    allowResponseEdits: false,
    publicationState: 'PUBLISHED',
    links: [
      {
        id: 'link-1',
        formId: 'form-1',
        targetType: 'EVENT',
        eventId: 'event-1',
        majorEventId: null,
        priceTierIds: [],
        target: {
          type: 'EVENT',
          id: 'event-1',
          name: 'Evento teste',
          emoji: '🎓',
        },
        audiences: ['SUBSCRIBERS', 'ATTENDEES'],
        insertInSubscriptionFlow: true,
        requiredInSubscriptionFlow: true,
        displayOrder: 0,
        availableFrom: null,
        availableUntil: null,
        notifyOnPublish: false,
        allowLecturerManualPublish: false,
        lastNotifiedAt: null,
        responseCount: 0,
        createdAt: '2026-07-01T10:00:00.000Z',
        updatedAt: '2026-07-01T10:00:00.000Z',
      },
    ],
    responseCount: 0,
    createdAt: '2026-07-01T10:00:00.000Z',
    updatedAt: '2026-07-01T10:00:00.000Z',
  };
}

function futureEventDates(daysFromNow = 1): { startDate: string; endDate: string } {
  const start = new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000);
  return {
    startDate: start.toISOString(),
    endDate: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
  };
}

describe('Event', () => {
  it('masks forbidden event resource lookups as shared not found', async () => {
    TestBed.resetTestingModule();
    const routeErrors = { navigate: vi.fn(() => Promise.resolve(true)) };
    const eventFixture = await createEventComponentFixture(
      {},
      {
        eventApi: { getEventPageData: () => throwError(() => new ForbiddenGraphqlError('forbidden')) },
        routeErrors,
      },
    );
    eventFixture.detectChanges();
    await eventFixture.whenStable();

    expect(routeErrors.navigate).toHaveBeenCalledWith(404);
    eventFixture.destroy();
  });

  it('masks forbidden preview token lookups as shared not found', async () => {
    TestBed.resetTestingModule();
    const routeErrors = { navigate: vi.fn(() => Promise.resolve(true)) };
    const previewFixture = await createEventComponentFixture(
      {},
      {
        eventApi: { getPreviewEventPageData: () => throwError(() => new ForbiddenGraphqlError('forbidden')) },
        routeParams: { previewToken: 'private-preview-token' },
        routeErrors,
      },
    );
    previewFixture.detectChanges();
    await previewFixture.whenStable();

    expect(routeErrors.navigate).toHaveBeenCalledWith(404);
    previewFixture.destroy();
  });

  it('renders both configured event livestream providers with external fallbacks', async () => {
    TestBed.resetTestingModule();
    const data = defaultEventPageData();
    data.event = { ...data.event, youtubeCode: 'event-video', twitchChannel: 'cacic' };
    const eventFixture = await createEventComponentFixture({}, { eventPageData: data });
    await eventFixture.whenStable();

    const element = eventFixture.nativeElement as HTMLElement;
    const frames = [...element.querySelectorAll('iframe')];
    expect(frames).toHaveLength(2);
    expect(frames.map((frame) => frame.getAttribute('src'))).toEqual(
      expect.arrayContaining([
        'https://www.youtube-nocookie.com/embed/event-video',
        expect.stringContaining('https://player.twitch.tv/?'),
      ]),
    );
    expect(element.querySelector('a[href="https://www.youtube.com/watch?v=event-video"]')).not.toBeNull();
    expect(element.querySelector('a[href="https://www.twitch.tv/cacic"]')).not.toBeNull();
    expect(element.querySelector('iframe[title="Transmissão do evento no YouTube"]')).not.toBeNull();
    expect(element.querySelector('iframe[title="Transmissão do evento na Twitch"]')).not.toBeNull();

    eventFixture.destroy();
  });

  it('keeps group interest available after a member event ends', async () => {
    TestBed.resetTestingModule();
    const data = defaultEventPageData();
    data.event = {
      ...data.event,
      endDate: new Date(Date.now() - 60_000).toISOString(),
      eventGroupId: 'group-1',
      eventGroup: { id: 'group-1', name: 'Grupo aberto', emoji: '🎓', interestEnabled: true },
    };
    const getState = vi.fn(() =>
      of({ interest: null, enabled: true, subscribed: false, endsAt: new Date(Date.now() + 86_400_000).toISOString() }),
    );
    TestBed.configureTestingModule({
      providers: [{ provide: InterestApiService, useValue: { getState, changes: NEVER } }],
    });
    const fixture = await createEventComponentFixture({}, { eventPageData: data, authenticated: true });
    await fixture.whenStable();
    expect(getState).toHaveBeenCalledWith('EVENT_GROUP', 'group-1');
    expect(fixture.nativeElement.querySelector('[aria-label="Interesse no grupo de eventos"] button')).not.toBeNull();
    fixture.destroy();
  });

  let component: Event;
  let fixture: ComponentFixture<Event>;
  beforeEach(async () => {
    fixture = await createEventComponentFixture({});
    await fixture.whenStable();
    component = fixture.componentInstance;
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('hides a removed prize-draw link and closes its live stream', async () => {
    TestBed.resetTestingModule();
    const updates = new Subject<void>();
    const availability = vi
      .fn()
      .mockReturnValueOnce(of([{ targetType: 'EVENT', targetId: 'event-1', drawCount: 1 }]))
      .mockReturnValueOnce(of([]));
    const liveFixture = await createEventComponentFixture(
      {},
      {
        authenticated: true,
        prizeDrawsApi: {
          availability,
          watch: vi.fn(() => updates),
        },
      },
    );
    liveFixture.detectChanges();
    await liveFixture.whenStable();

    expect((liveFixture.nativeElement as HTMLElement).textContent).toContain('Sorteios');

    updates.next();
    updates.next();
    await waitForDrawRefresh(liveFixture);
    liveFixture.detectChanges();

    expect(availability).toHaveBeenCalledTimes(2);
    expect((liveFixture.nativeElement as HTMLElement).textContent).not.toContain('Sorteios');
    expect(updates.observed).toBe(false);
  });

  it('keeps catalog discovery active and opens the target stream when the first draw appears', async () => {
    TestBed.resetTestingModule();
    const catalogUpdates = new Subject<void>();
    const watch = vi.fn(() => NEVER);
    const availability = vi
      .fn()
      .mockReturnValueOnce(of([]))
      .mockReturnValueOnce(of([{ targetType: 'EVENT', targetId: 'event-1', drawCount: 1 }]));
    const liveFixture = await createEventComponentFixture(
      {},
      {
        authenticated: true,
        prizeDrawsApi: {
          availability,
          watch,
        },
        realtimeInvalidations: { watchCatalog: vi.fn(() => catalogUpdates) },
      },
    );
    liveFixture.detectChanges();
    await liveFixture.whenStable();

    expect(watch).not.toHaveBeenCalled();
    expect((liveFixture.nativeElement as HTMLElement).textContent).not.toContain('Sorteios');

    catalogUpdates.next();
    await waitForDrawRefresh(liveFixture);
    liveFixture.detectChanges();

    expect(availability).toHaveBeenCalledTimes(2);
    expect(watch).toHaveBeenCalledWith({ targetType: 'EVENT', targetId: 'event-1' });
    expect((liveFixture.nativeElement as HTMLElement).textContent).toContain('Sorteios');
  });

  it('keeps catalog discovery active after the initial prize-draw availability request fails', async () => {
    TestBed.resetTestingModule();
    const catalogUpdates = new Subject<void>();
    const availability = vi
      .fn()
      .mockReturnValueOnce(throwError(() => new Error('Falha transitória')))
      .mockReturnValueOnce(of([{ targetType: 'EVENT', targetId: 'event-1', drawCount: 1 }]));
    const liveFixture = await createEventComponentFixture(
      {},
      {
        authenticated: true,
        prizeDrawsApi: { availability, watch: vi.fn(() => NEVER) },
        realtimeInvalidations: { watchCatalog: vi.fn(() => catalogUpdates) },
      },
    );
    liveFixture.detectChanges();
    await liveFixture.whenStable();

    expect((liveFixture.nativeElement as HTMLElement).textContent).not.toContain('Sorteios');

    catalogUpdates.next();
    await waitForDrawRefresh(liveFixture);
    liveFixture.detectChanges();

    expect(availability).toHaveBeenCalledTimes(2);
    expect((liveFixture.nativeElement as HTMLElement).textContent).toContain('Sorteios');
  });

  it('does not query or stream authenticated prize draws for an anonymous event page', async () => {
    TestBed.resetTestingModule();
    const availability = vi.fn(() => of([]));
    const watch = vi.fn(() => NEVER);
    const liveFixture = await createEventComponentFixture(
      {},
      {
        prizeDrawsApi: { availability, watch },
      },
    );
    liveFixture.detectChanges();
    await liveFixture.whenStable();

    expect(availability).not.toHaveBeenCalled();
    expect(watch).not.toHaveBeenCalled();
  });

  it('keeps an available prize-draw link when a live availability refresh fails', async () => {
    TestBed.resetTestingModule();
    const updates = new Subject<void>();
    const liveFixture = await createEventComponentFixture(
      {},
      {
        authenticated: true,
        prizeDrawsApi: {
          availability: vi
            .fn()
            .mockReturnValueOnce(of([{ targetType: 'EVENT', targetId: 'event-1', drawCount: 1 }]))
            .mockReturnValueOnce(throwError(() => new Error('Falha transitória'))),
          watch: vi.fn(() => updates),
        },
      },
    );
    liveFixture.detectChanges();
    await liveFixture.whenStable();

    updates.next();
    await waitForDrawRefresh(liveFixture);

    expect((liveFixture.nativeElement as HTMLElement).textContent).toContain('Sorteios');
  });

  it('uses a concise toolbar label and renders the event name in the page body', () => {
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('mat-toolbar > span:not(.toolbar-spacer)')?.textContent?.trim()).toBe('Evento');
    expect(host.querySelector('mat-toolbar h1')).toBeNull();
    expect(host.querySelector('.event-header h1')?.textContent?.trim()).toBe('Evento teste');
    expect(host.querySelector('[aria-label="Copiar identificador do evento"]')?.hasAttribute('mattooltip')).toBe(false);
  });

  it('renders formatted descriptions without creating unsafe HTML', async () => {
    TestBed.resetTestingModule();
    const eventPageData = defaultEventPageData();
    eventPageData.event = {
      ...eventPageData.event,
      description: '## Conteúdo\n\n**Importante** <img src=x onerror=alert(1)>',
    };
    const newFixture = await createEventComponentFixture({}, { eventPageData });
    await newFixture.whenStable();

    const description = (newFixture.nativeElement as HTMLElement).querySelector('lib-markdown');
    expect(description?.querySelector('h2')?.textContent).toBe('Conteúdo');
    expect(description?.querySelector('strong')?.textContent).toBe('Importante');
    expect(description?.querySelector('img')).toBeNull();
    expect(description?.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it.each([
    {
      locationName: 'Auditório',
      locationDescription: 'Auditório - Bloco 5',
      locationDetails: 'Bloco 5',
      expected: 'Auditório Bloco 5',
    },
    { locationName: null, locationDescription: 'Bloco 5', locationDetails: 'Bloco 5', expected: 'Bloco 5' },
  ])('renders each location detail only once: $expected', async ({ expected, ...location }) => {
    TestBed.resetTestingModule();
    const eventPageData = defaultEventPageData();
    eventPageData.event = { ...eventPageData.event, ...location };
    const newFixture = await createEventComponentFixture({}, { eventPageData });
    await newFixture.whenStable();

    const line = (newFixture.nativeElement as HTMLElement)
      .querySelector('.location-line')
      ?.cloneNode(true) as HTMLElement;
    line.querySelector('mat-icon')?.remove();
    expect(line.textContent?.replace(/\s+/g, ' ').trim()).toBe(expected);
  });

  it('publishes complete metadata and structured data for public events', async () => {
    TestBed.resetTestingModule();
    const eventPageData = defaultEventPageData();
    eventPageData.event = {
      ...eventPageData.event,
      shortDescription: 'Uma introdução prática à computação para estudantes.',
      locationDescription: 'Auditório da FCT-Unesp',
      latitude: -22.123,
      longitude: -51.456,
    };
    const newFixture = await createEventComponentFixture({}, { eventPageData });
    await newFixture.whenStable();

    expect(document.title).toBe('Evento teste - CACiC Eventos');
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(
      'Uma introdução prática à computação para estudantes.',
    );
    expect(document.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(
      'https://eventos.cacic.com.br/app/event/event-1',
    );
    expect(document.querySelector('meta[name="twitter:card"]')?.getAttribute('content')).toBe('summary_large_image');
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      'https://eventos.cacic.com.br/app/event/event-1',
    );

    const structuredData = JSON.parse(document.getElementById('event-page-structured-data')?.textContent ?? '') as {
      '@type': string;
      location: { name: string; geo: { latitude: number; longitude: number } };
    };
    expect(structuredData).toMatchObject({
      '@type': 'Event',
      name: 'Evento teste',
      location: {
        name: 'Auditório da FCT-Unesp',
        geo: { latitude: -22.123, longitude: -51.456 },
      },
    });
  });

  it('prevents temporary previews from being indexed or canonicalized', async () => {
    TestBed.resetTestingModule();
    const eventPageData = defaultEventPageData({
      preview: {
        previewAt: '2026-07-01T10:00:00.000Z',
        expiresAt: '2026-07-01T11:00:00.000Z',
      },
    });
    const newFixture = await createEventComponentFixture(
      {},
      {
        eventPageData,
        routeParams: { previewToken: 'preview-token' },
        eventApi: { getPreviewEventPageData: () => of(eventPageData) },
      },
    );
    await newFixture.whenStable();

    expect(document.title).toBe('Pré-visualização: Evento teste - CACiC Eventos');
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe(
      'noindex, nofollow, noarchive, nosnippet',
    );
    expect(document.querySelector('meta[property="og:url"]')).toBeNull();
    expect(document.querySelector('link[rel="canonical"]')).toBeNull();
    expect(document.getElementById('event-page-structured-data')).toBeNull();
  });

  it('should use back query parameter as return URL', async () => {
    const testBackUrl = '/validate?certificateId=123';
    TestBed.resetTestingModule();
    const newFixture = await createEventComponentFixture({ back: testBackUrl });
    await newFixture.whenStable();
    const newComponent = newFixture.componentInstance;

    expect(newComponent.backUrl()).toBe(testBackUrl);
  });

  it('should fall back to returnUrl if back parameter is not provided', async () => {
    const testReturnUrl = '/calendar';
    TestBed.resetTestingModule();
    const newFixture = await createEventComponentFixture({ returnUrl: testReturnUrl });
    await newFixture.whenStable();
    const newComponent = newFixture.componentInstance;

    expect(newComponent.backUrl()).toBe(testReturnUrl);
  });

  it('should prioritize back over returnUrl if both are provided', async () => {
    const testBackUrl = '/validate?certificateId=123';
    const testReturnUrl = '/calendar';
    TestBed.resetTestingModule();
    const newFixture = await createEventComponentFixture({ back: testBackUrl, returnUrl: testReturnUrl });
    await newFixture.whenStable();
    const newComponent = newFixture.componentInstance;

    expect(newComponent.backUrl()).toBe(testBackUrl);
  });

  it('should default to /menu if neither back nor returnUrl is provided', async () => {
    expect(component.backUrl()).toBe('/menu');
  });

  it('redirects a standalone sports event to its match viewer', async () => {
    TestBed.resetTestingModule();
    const eventPageData = defaultEventPageData();
    eventPageData.event = { ...eventPageData.event, sportsMatch: sportsMatchMarker() };
    const newFixture = await createEventComponentFixture({}, { eventPageData });
    await newFixture.whenStable();

    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/sports/match', 'match-1'], {
      queryParams: { returnUrl: '/menu' },
      replaceUrl: true,
    });
  });

  it.each(['major-event/:majorEventId/subscription', 'major-event/:majorEventId/ranked-subscription'])(
    'keeps sports event details inside the registration flow for %s',
    async (parentRoutePath) => {
      TestBed.resetTestingModule();
      const eventPageData = defaultEventPageData();
      eventPageData.event = { ...eventPageData.event, sportsMatch: sportsMatchMarker() };
      const newFixture = await createEventComponentFixture({}, { eventPageData, parentRoutePath });
      await newFixture.whenStable();

      expect(TestBed.inject(Router).navigate).not.toHaveBeenCalled();
    },
  );

  it('does not offer standalone registration when an event group belongs to a major event', () => {
    const groupChild = {
      ...defaultEventPageData().event,
      allowSubscription: true,
      eventGroupId: 'major-group',
      eventGroup: createPublicEventGroup({ id: 'major-group', majorEventId: 'major-1' }),
    };

    expect(component.hasStandaloneSubscription(groupChild)).toBe(false);
  });

  it('explains when the selected tier does not allow an event opened from registration', async () => {
    TestBed.resetTestingModule();
    const eventPageData = defaultEventPageData();
    eventPageData.event = { ...eventPageData.event, majorEventId: 'major-1', allowSubscription: true };
    const newFixture = await createEventComponentFixture(
      { tierEventAllowed: 'false' },
      {
        eventPageData,
        parentRoutePath: 'major-event/:majorEventId/subscription',
      },
    );
    newFixture.detectChanges();
    await newFixture.whenStable();
    const eventPage = newFixture.componentInstance;

    expect(eventPage.unavailableInSelectedTier()).toBe(true);
    expect(eventPage.canSubscribe(eventPageData)).toBe(false);
    expect(eventPage.subscriptionStatusLine(eventPageData)).toBe(
      'Este evento não está incluído na modalidade selecionada do grande evento.',
    );
    expect((newFixture.nativeElement as HTMLElement).textContent).toContain(
      'Este evento não está incluído na modalidade selecionada do grande evento.',
    );
  });

  it.each(['https://evil.example/map', '//evil.example/map', '/\\evil.example/map', 'map'])(
    'should reject unsafe back URL %s',
    async (unsafeBackUrl) => {
      TestBed.resetTestingModule();
      const newFixture = await createEventComponentFixture({ back: unsafeBackUrl });
      await newFixture.whenStable();

      expect(newFixture.componentInstance.backUrl()).toBe('/menu');
    },
  );

  it('should preserve a filtered map URL for back navigation', async () => {
    TestBed.resetTestingModule();
    const newFixture = await createEventComponentFixture({
      back: '/map?participacao=meus&periodo=hoje',
    });
    await newFixture.whenStable();

    expect(newFixture.componentInstance.backUrl()).toBe('/map?participacao=meus&periodo=hoje');
  });

  it('renders lecturer profiles with contact links', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.textContent).toContain('Ada Lovelace');
    expect(compiled.textContent).toContain('Pioneira em computação.');
    expect(compiled.querySelector('a[href="mailto:ada@example.com"]')).toBeTruthy();
    expect(compiled.querySelector('a[href="https://wa.me/5518999999999"]')).toBeTruthy();
    expect(compiled.querySelector('a[href="https://linkedin.com/in/ada-lovelace"]')).toBeTruthy();
  });

  it('requests higher quality Google lecturer pictures', () => {
    expect(component.googlePictureUrl('https://lh3.googleusercontent.com/a/ACg8ocK=s96-c')).toBe(
      'https://lh3.googleusercontent.com/a/ACg8ocK=s512-c',
    );
    expect(component.googlePictureUrl('https://lh3.googleusercontent.com/a-/ALV-UjV/s128/photo.jpg')).toBe(
      'https://lh3.googleusercontent.com/a-/ALV-UjV/s512/photo.jpg',
    );
  });

  it('answers required subscription-flow forms before saving a standalone event subscription', async () => {
    TestBed.resetTestingModule();
    const dates = futureEventDates();
    const listCurrentUserForms = vi.fn(() => of([subscriptionFormFixture()]));
    const getCurrentUserResponse = vi.fn(() => of(null));
    const open = vi.fn(() => ({ afterClosed: () => of({ confirmed: true }) }));
    const eventPageData = defaultEventPageData({
      event: {
        ...defaultEventPageData().event,
        allowSubscription: true,
        ...dates,
      },
    });
    const subscribeToEvent = vi.fn(() => of(eventPageData.event));
    const newFixture = await createEventComponentFixture(
      {},
      {
        authenticated: true,
        eventPageData,
        eventApi: { subscribeToEvent },
        formsApi: { listCurrentUserForms, getCurrentUserResponse },
        dialog: { open: open as never },
      },
    );
    await newFixture.whenStable();
    const newComponent = newFixture.componentInstance;

    newComponent.subscribe(eventPageData);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const flow = newComponent.subscriptionFormFlow();
    expect(flow).not.toBeNull();
    if (!flow) {
      throw new Error('Expected the standalone subscription form flow to be prepared.');
    }
    const draft = {
      ...flow.draft,
      answersByKey: {
        ...flow.draft.answersByKey,
        [subscriptionFormKey(flow.forms[0])]: [{ elementId: 'shirt-size', value: 'm' }],
      },
    };
    newComponent.reviewSubscription(draft);

    expect(listCurrentUserForms).toHaveBeenCalledWith({
      targetType: 'EVENT',
      eventId: 'event-1',
      majorEventId: null,
      subscriptionFlowOnly: true,
    });
    expect(open).toHaveBeenCalledWith(
      SubscriptionReviewDialog,
      expect.objectContaining({
        data: expect.objectContaining({ event: eventPageData.event, forms: flow.forms, draft }),
      }),
    );
    expect(subscribeToEvent).toHaveBeenCalledWith(
      'event-1',
      [
        {
          formId: 'form-1',
          linkId: 'link-1',
          targetType: 'EVENT',
          eventId: 'event-1',
          answersJson: JSON.stringify([{ elementId: 'shirt-size', value: 'm' }]),
        },
      ],
      false,
    );
  });

  it('keeps multiple-response subscription forms editable after an existing response', async () => {
    TestBed.resetTestingModule();
    const dates = futureEventDates();
    const form = {
      ...subscriptionFormFixture(),
      responseMode: 'MULTIPLE_PER_TARGET' as const,
      allowResponseEdits: false,
    };
    const existingResponse: PublicEventFormResponse = {
      id: 'response-1',
      formId: 'form-1',
      linkId: 'link-1',
      targetType: 'EVENT',
      eventId: 'event-1',
      majorEventId: null,
      personId: 'person-1',
      respondentName: 'Ada Lovelace',
      respondentEmail: 'ada@example.com',
      answersJson: JSON.stringify([{ elementId: 'shirt-size', value: 'm' }]),
      source: 'SUBSCRIPTION_FLOW',
      submittedAt: '2026-07-06T12:00:00.000Z',
      updatedAt: '2026-07-06T12:00:00.000Z',
    };
    const eventPageData = defaultEventPageData({
      event: {
        ...defaultEventPageData().event,
        allowSubscription: true,
        ...dates,
      },
    });
    const newFixture = await createEventComponentFixture(
      {},
      {
        authenticated: true,
        eventPageData,
        formsApi: {
          listCurrentUserForms: vi.fn(() => of([form])),
          getCurrentUserResponse: vi.fn(() => of(existingResponse)),
        },
      },
    );
    await newFixture.whenStable();

    newFixture.componentInstance.subscribe(eventPageData);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(newFixture.componentInstance.subscriptionFormFlow()?.forms).toEqual([
      expect.objectContaining({
        submitted: true,
        editable: true,
      }),
    ]);
  });

  it('displays available forms for authenticated attendees without requiring a subscription', async () => {
    TestBed.resetTestingModule();
    const form = {
      ...subscriptionFormFixture(),
      links: [
        {
          ...subscriptionFormFixture().links[0],
          insertInSubscriptionFlow: false,
          availableFrom: '2026-07-01T10:00:00.000Z',
          availableUntil: null,
        },
      ],
    };
    const listCurrentUserForms = vi.fn(() => of([form]));
    const eventPageData = defaultEventPageData({
      currentUserAttendance: {
        eventId: 'event-1',
        attendedAt: '2026-07-06T12:00:00.000Z',
      },
      currentUserSubscription: null,
    });
    const newFixture = await createEventComponentFixture(
      {},
      {
        authenticated: true,
        eventPageData,
        formsApi: { listCurrentUserForms },
      },
    );
    await newFixture.whenStable();
    newFixture.detectChanges();
    await newFixture.whenStable();

    const compiled = newFixture.nativeElement as HTMLElement;

    expect(listCurrentUserForms).toHaveBeenCalledWith({
      targetType: 'EVENT',
      eventId: 'event-1',
      majorEventId: null,
    });
    expect(compiled.textContent).toContain('Formulários');
    expect(compiled.textContent).toContain('Pesquisa de camiseta');
    const [formLink] = newFixture.componentInstance.availableFormLinks();
    expect(newFixture.componentInstance.formRoute(formLink)).toEqual(['/profile', 'forms', 'form-1']);
    expect(newFixture.componentInstance.formQueryParams(formLink)).toEqual({
      targetType: 'EVENT',
      targetId: 'event-1',
      linkId: 'link-1',
    });
  });

  it('asks the backend for authorized forms even without attendance or an enabled interest toggle', async () => {
    TestBed.resetTestingModule();
    const listCurrentUserForms = vi.fn(() => of([]));
    const newFixture = await createEventComponentFixture(
      {},
      {
        authenticated: true,
        eventPageData: defaultEventPageData({
          currentUserAttendance: null,
          currentUserSubscription: null,
        }),
        formsApi: { listCurrentUserForms },
      },
    );
    await newFixture.whenStable();
    newFixture.detectChanges();

    expect(listCurrentUserForms).toHaveBeenCalledWith({ targetType: 'EVENT', eventId: 'event-1', majorEventId: null });
    expect((newFixture.nativeElement as HTMLElement).textContent).not.toContain('Formulários');
  });

  it('shows released results and hides closed forms without released results for attendees', async () => {
    TestBed.resetTestingModule();
    const answerClosedForm = {
      ...subscriptionFormFixture(),
      id: 'form-closed',
      name: 'Formulário encerrado',
      resultsPublic: false,
      resultsLive: false,
      links: [
        {
          ...subscriptionFormFixture().links[0],
          id: 'link-closed',
          formId: 'form-closed',
          availableFrom: '2026-07-01T10:00:00.000Z',
          availableUntil: '2026-07-02T10:00:00.000Z',
        },
      ],
    };
    const releasedResultsForm = {
      ...subscriptionFormFixture(),
      id: 'form-results',
      name: 'Avaliação publicada',
      resultsPublic: true,
      resultsLive: false,
      links: [
        {
          ...subscriptionFormFixture().links[0],
          id: 'link-results',
          formId: 'form-results',
          availableFrom: '2026-07-01T10:00:00.000Z',
          availableUntil: '2026-07-02T10:00:00.000Z',
        },
      ],
    };
    const newFixture = await createEventComponentFixture(
      {},
      {
        authenticated: true,
        eventPageData: defaultEventPageData({
          currentUserAttendance: {
            eventId: 'event-1',
            attendedAt: '2026-07-06T12:00:00.000Z',
          },
        }),
        formsApi: {
          listCurrentUserForms: vi.fn(() => of([answerClosedForm, releasedResultsForm])),
        },
      },
    );
    await newFixture.whenStable();
    newFixture.detectChanges();
    await newFixture.whenStable();

    const text = (newFixture.nativeElement as HTMLElement).textContent ?? '';

    expect(text).not.toContain('Formulário encerrado');
    expect(text).toContain('Resultados: Avaliação publicada');
  });

  it('loads subscription-flow forms for all eligible events in a grouped event subscription', async () => {
    TestBed.resetTestingModule();
    const eventDates = futureEventDates();
    const siblingEventDates = futureEventDates(2);
    const groupEvent = {
      ...defaultEventPageData().event,
      id: 'event-2',
      name: 'Evento irmão',
      allowSubscription: true,
      eventGroupId: 'group-1',
      ...siblingEventDates,
    };
    const eventPageData = defaultEventPageData({
      event: {
        ...defaultEventPageData().event,
        allowSubscription: true,
        eventGroupId: 'group-1',
        ...eventDates,
      },
    });
    const siblingForm = {
      ...subscriptionFormFixture(),
      id: 'form-2',
      name: 'Termo obrigatório',
      links: [
        {
          ...subscriptionFormFixture().links[0],
          id: 'link-2',
          formId: 'form-2',
          eventId: 'event-2',
          target: {
            type: 'EVENT' as const,
            id: 'event-2',
            name: 'Evento irmão',
            emoji: '🎓',
          },
        },
      ],
    };
    const listPublicEventGroupEvents = vi.fn(() => of([eventPageData.event, groupEvent]));
    const listCurrentUserForms = vi.fn((input: { eventId?: string | null; subscriptionFlowOnly?: boolean }) =>
      of(input.subscriptionFlowOnly && input.eventId === 'event-2' ? [siblingForm] : []),
    );
    const getCurrentUserResponse = vi.fn(() => of(null));
    const subscribeToEvent = vi.fn(() => of(eventPageData.event));
    const open = vi.fn(() => ({ afterClosed: () => of({ confirmed: true }) }));
    const newFixture = await createEventComponentFixture(
      {},
      {
        authenticated: true,
        eventPageData,
        eventApi: { listPublicEventGroupEvents, subscribeToEvent },
        formsApi: { listCurrentUserForms, getCurrentUserResponse },
        dialog: { open: open as never },
      },
    );
    await newFixture.whenStable();

    newFixture.componentInstance.subscribe(eventPageData);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const flow = newFixture.componentInstance.subscriptionFormFlow();
    expect(flow).not.toBeNull();
    if (!flow) {
      throw new Error('Expected the grouped standalone subscription form flow to be prepared.');
    }
    const draft = {
      ...flow.draft,
      answersByKey: {
        ...flow.draft.answersByKey,
        [subscriptionFormKey(flow.forms[0])]: [{ elementId: 'shirt-size', value: 'm' }],
      },
    };
    newFixture.componentInstance.reviewSubscription(draft);

    expect(listPublicEventGroupEvents).toHaveBeenCalledWith('group-1');
    expect(listCurrentUserForms).toHaveBeenCalledWith({
      targetType: 'EVENT',
      eventId: 'event-1',
      majorEventId: null,
      subscriptionFlowOnly: true,
    });
    expect(listCurrentUserForms).toHaveBeenCalledWith({
      targetType: 'EVENT',
      eventId: 'event-2',
      majorEventId: null,
      subscriptionFlowOnly: true,
    });
    expect(open).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: expect.objectContaining({
          event: eventPageData.event,
          events: [eventPageData.event, groupEvent],
          forms: [expect.objectContaining({ form: siblingForm, targetId: 'event-2' })],
          draft,
        }),
      }),
    );
    expect(subscribeToEvent).toHaveBeenCalledWith(
      'event-1',
      [
        {
          formId: 'form-2',
          linkId: 'link-2',
          targetType: 'EVENT',
          eventId: 'event-2',
          answersJson: JSON.stringify([{ elementId: 'shirt-size', value: 'm' }]),
        },
      ],
      false,
    );
  });
});

function sportsMatchMarker() {
  return {
    id: 'match-1',
    categoryId: 'category-1',
    category: { tournamentId: 'tournament-1' },
  };
}
