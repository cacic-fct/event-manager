import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { AuthService } from '@cacic-fct/shared-angular';
import { Subject, of, throwError } from 'rxjs';
import { PublicFeatureFlagService } from '../feature-flags/public-feature-flag.service';
import type { Interruption } from './interruption-flow';
import { INTERRUPTION_FLOW, INTERRUPTION_PRIORITY_ORDERS, InterruptionFlow } from './interruption-flow';
import { InterruptionCoordinatorService, selectNextInterruption } from './interruption-coordinator.service';

const attendance = interruption('online-attendance', 'NORMAL', 100);
const requiredForm = interruption('required-subscription-form', 'NORMAL', 200);
const urgent = interruption('urgent-security-action', 'URGENT', 500);

describe('selectNextInterruption', () => {
  it('keeps online attendance ahead of required subscription forms', () => {
    expect(selectNextInterruption([requiredForm, attendance], { currentUrl: '/menu' })).toBe(attendance);
  });

  it('keeps urgent flows ahead of every normal flow', () => {
    expect(selectNextInterruption([attendance, urgent, requiredForm], { currentUrl: '/menu' })).toBe(urgent);
  });

  it('does not interrupt focused registration, payment, attendance, or sports operation workflows with normal flows', () => {
    expect(selectNextInterruption([attendance, requiredForm], { currentUrl: '/profile/forms/form-1' })).toBeNull();
    expect(
      selectNextInterruption([attendance, requiredForm], { currentUrl: '/attendance/register/event-1' }),
    ).toBeNull();
    expect(
      selectNextInterruption([attendance, requiredForm], { currentUrl: '/attendance/collect/event-1' }),
    ).toBeNull();
    expect(
      selectNextInterruption([attendance, requiredForm], {
        currentUrl: '/major-event/major-1/ranked-subscription?step=rank',
      }),
    ).toBeNull();
    expect(
      selectNextInterruption([attendance, requiredForm], { currentUrl: '/major-event/major-1/payment' }),
    ).toBeNull();
    expect(
      selectNextInterruption([attendance, requiredForm], { currentUrl: '/tournament/tournament-1/subscribe' }),
    ).toBeNull();
    expect(
      selectNextInterruption([attendance, requiredForm], { currentUrl: '/sports/operate/match-1?mode=CHECK_IN' }),
    ).toBeNull();
    expect(selectNextInterruption([attendance, requiredForm], { currentUrl: '/sports/team/team-1' })).toBeNull();
  });

  it('still permits urgent interruptions on protected normal-flow pages', () => {
    expect(selectNextInterruption([urgent, attendance], { currentUrl: '/profile/forms/form-1' })).toBe(urgent);
  });
});

describe('InterruptionCoordinatorService', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('starts checks, reacts to flow changes and navigation, and stops listening on cleanup', async () => {
    const changes = new Subject<void>();
    const flow = {
      resolve: vi.fn(() => of(urgent)),
      changes: () => changes,
    } satisfies InterruptionFlow;
    const { events, router, service } = createService([flow]);

    service.start();
    expect(router.navigateByUrl).toHaveBeenCalledWith(urgent.target);

    await settleNavigation();
    router.navigateByUrl.mockClear();
    changes.next();
    expect(router.navigateByUrl).toHaveBeenCalledWith(urgent.target);

    await settleNavigation();
    router.navigateByUrl.mockClear();
    events.next(new NavigationEnd(1, '/menu', '/menu'));
    expect(router.navigateByUrl).toHaveBeenCalledWith(urgent.target);

    service.ngOnDestroy();
    await settleNavigation();
    router.navigateByUrl.mockClear();
    changes.next();
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('does not repeat a normal interruption after its first trigger, but allows another normal interruption', async () => {
    const changes = new Subject<void>();
    let currentInterruption = attendance;
    const flow = {
      resolve: vi.fn(() => of(currentInterruption)),
      changes: () => changes,
    } satisfies InterruptionFlow;
    const { router, service } = createService([flow]);

    service.start();
    expect(router.navigateByUrl).toHaveBeenCalledWith(attendance.target);

    await settleNavigation();
    router.navigateByUrl.mockClear();
    changes.next();
    expect(router.navigateByUrl).not.toHaveBeenCalled();

    currentInterruption = requiredForm;
    changes.next();
    expect(router.navigateByUrl).toHaveBeenCalledWith(requiredForm.target);
  });

  it('keeps a required swap pending across navigation, without diverting payment or the review screen', async () => {
    const swap = {
      ...interruption('schedule:pending', 'NORMAL', INTERRUPTION_PRIORITY_ORDERS.SCHEDULE_CHANGE),
      persistent: true,
    };
    const { service, router, events } = createService([{ resolve: () => of(swap) }]);
    service.start();
    expect(router.navigateByUrl).toHaveBeenCalledExactlyOnceWith(swap.target);
    await settleNavigation();
    router.navigateByUrl.mockClear();
    for (const url of ['/schedule-changes?atividade=event', '/major-event/major/payment']) {
      router.url = url;
      events.next(new NavigationEnd(1, url, url));
      expect(router.navigateByUrl).not.toHaveBeenCalled();
    }
    router.url = '/menu';
    events.next(new NavigationEnd(2, router.url, router.url));
    expect(router.navigateByUrl).toHaveBeenCalledExactlyOnceWith(swap.target);
  });

  it('waits for a higher-priority interruption before allowing the default redirect candidate', () => {
    const interruptionResolution = new Subject<Interruption | null>();
    const defaultRedirect = interruption(
      'default-redirect:/calendar',
      'NORMAL',
      INTERRUPTION_PRIORITY_ORDERS.DEFAULT_REDIRECT,
    );
    const defaultFlow = {
      isFallback: true,
      resolve: vi.fn(() => of(defaultRedirect)),
    } satisfies InterruptionFlow;
    const competingFlow = { resolve: vi.fn(() => interruptionResolution) } satisfies InterruptionFlow;
    const { router, service } = createService([defaultFlow, competingFlow]);

    service.start();

    expect(defaultFlow.resolve).not.toHaveBeenCalled();
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    interruptionResolution.next(attendance);
    interruptionResolution.complete();

    expect(router.navigateByUrl).toHaveBeenCalledWith(attendance.target);
    expect(defaultFlow.resolve).not.toHaveBeenCalled();
  });

  it('isolates a failed flow and still follows a valid interruption', () => {
    const failingFlow = {
      resolve: vi.fn(() => throwError(() => new Error('offline'))),
    } satisfies InterruptionFlow;
    const { router, service } = createService([failingFlow, { resolve: () => of(urgent) }]);

    service.start();

    expect(router.navigateByUrl).toHaveBeenCalledWith(urgent.target);
  });

  it('does not navigate when logout happens while an interruption is resolving', () => {
    const resolution = new Subject<Interruption | null>();
    const auth = signal(true);
    const { router, service } = createService([{ resolve: () => resolution }], auth);

    service.start();
    auth.set(false);
    resolution.next(attendance);
    resolution.complete();

    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('does not navigate when the global kill switch is disabled while an interruption is resolving', () => {
    const resolution = new Subject<Interruption | null>();
    const interruptionsEnabled = signal(true);
    const { router, service } = createService([{ resolve: () => resolution }], signal(true), interruptionsEnabled);

    service.start();
    interruptionsEnabled.set(false);
    resolution.next(attendance);
    resolution.complete();

    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('does not resolve or navigate interruptions when the global kill switch is disabled', () => {
    const flow = { resolve: vi.fn(() => of(attendance)) } satisfies InterruptionFlow;
    const { router, service } = createService([flow], signal(true), signal(false));

    service.start();

    expect(flow.resolve).not.toHaveBeenCalled();
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('still allows the default redirect fallback when the interruption kill switch is disabled', () => {
    const defaultRedirect = interruption(
      'default-redirect:/calendar',
      'NORMAL',
      INTERRUPTION_PRIORITY_ORDERS.DEFAULT_REDIRECT,
    );
    const flow = { isFallback: true, resolve: vi.fn(() => of(defaultRedirect)) } satisfies InterruptionFlow;
    const { router, service } = createService([flow], signal(true), signal(false));

    service.start();

    expect(flow.resolve).toHaveBeenCalled();
    expect(router.navigateByUrl).toHaveBeenCalledWith(defaultRedirect.target);
  });

  it('keeps interruptions active when the noredirect query parameter is present', () => {
    const flow = { resolve: vi.fn(() => of(attendance)) } satisfies InterruptionFlow;
    const { router, service } = createService([flow]);
    router.url = '/calendar?noredirect';

    service.start();

    expect(flow.resolve).toHaveBeenCalledWith({ currentUrl: '/calendar?noredirect' });
    expect(router.navigateByUrl).toHaveBeenCalledWith(attendance.target);
  });
});

function createService(
  flows: readonly InterruptionFlow[],
  authenticated = signal(true),
  interruptionsEnabled = signal(true),
): {
  events: Subject<unknown>;
  router: { navigateByUrl: ReturnType<typeof vi.fn>; url: string };
  service: InterruptionCoordinatorService;
} {
  const events = new Subject<unknown>();
  const router = {
    events,
    navigateByUrl: vi.fn(() => Promise.resolve(true)),
    url: '/menu',
  };

  TestBed.configureTestingModule({
    providers: [
      InterruptionCoordinatorService,
      { provide: AuthService, useValue: { isAuthenticated: authenticated } },
      { provide: PublicFeatureFlagService, useValue: { booleanValue: () => interruptionsEnabled() } },
      { provide: Router, useValue: router },
      { provide: PLATFORM_ID, useValue: 'browser' },
      ...flows.map((flow) => ({ provide: INTERRUPTION_FLOW, useValue: flow, multi: true })),
    ],
  });

  return {
    events,
    router,
    service: TestBed.inject(InterruptionCoordinatorService),
  };
}

async function settleNavigation(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function interruption(id: string, priority: Interruption['priority'], priorityOrder: number): Interruption {
  return {
    id,
    priority,
    priorityOrder,
    target: {} as Interruption['target'],
  };
}
