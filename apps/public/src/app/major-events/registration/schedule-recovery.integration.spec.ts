import { registerLocaleData } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import localePt from '@angular/common/locales/pt';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import {
  createPublicEvent,
  createPublicMajorEvent,
  createPublicMajorEventPrice,
  publicFixtureDateFromNow,
} from '@cacic-fct/event-manager-public-testing';
import { AuthService } from '@cacic-fct/shared-angular/auth';
import { NEVER, of } from 'rxjs';
import { AnalyticsService } from '../../analytics/analytics.service';
import { MyDayStore } from '../../my-day/my-day.store';
import { RankedMajorEventSubscription } from './ranked/ranked-subscription';
import { MajorEventSubscriptionRealtimeService } from './realtime.service';
import { MajorEventSubscription } from './standard/subscription';
import { SubscriptionFormFlowService } from './standard/subscription-form-flow.service';

registerLocaleData(localePt);

function currentDialog() {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error('Diálogo de revisão ausente.');
  return dialog;
}

async function setup(ranked: boolean) {
  const majorEvent = createPublicMajorEvent({
    id: 'major',
    isPaymentRequired: true,
    majorEventPrices: [createPublicMajorEventPrice()],
    rankedSubscriptionEnabled: ranked,
    requiresImageLicenseAgreement: false,
  });
  const activity = (id: string, hour: number) =>
    createPublicEvent({
      id,
      name: 'Oficina ' + id,
      majorEventId: majorEvent.id,
      startDate: publicFixtureDateFromNow(2, hour),
      endDate: publicFixtureDateFromNow(2, hour + 1),
    });
  const source = activity('anterior', 12);
  const target = activity('alternativa', 15);
  const automatic = { ...activity('obrigatória', 10), autoSubscribe: true, type: 'OTHER' as const };
  const retained = { ...activity('mantida', 17), type: 'PALESTRA' as const };
  const events = [automatic, source, target, retained];
  const subscription = {
    id: 'existing',
    majorEventId: majorEvent.id,
    subscriptionStatus: 'CONFIRMED',
    paymentTier: 'Estudante',
    amountPaid: 2500,
    paymentDate: publicFixtureDateFromNow(-1),
    imageLicenseAgreementAccepted: true,
    majorEvent,
    selectedEvents: [automatic, source, retained],
  };
  const refresh = vi.fn();
  const paramMap = convertToParamMap({ majorEventId: 'major' });
  const queryParamMap = convertToParamMap({ trocar: source.id, alternativa: target.id });
  TestBed.configureTestingModule({
    imports: [MajorEventSubscription, RankedMajorEventSubscription],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideNoopAnimations(),
      provideRouter([]),
      {
        provide: ActivatedRoute,
        useValue: { paramMap: of(paramMap), queryParamMap: of(queryParamMap), snapshot: { paramMap, queryParamMap } },
      },
      { provide: AuthService, useValue: { isAuthenticated: signal(true) } },
      { provide: AnalyticsService, useValue: { trackMajorEventSubscription: vi.fn() } },
      { provide: MajorEventSubscriptionRealtimeService, useValue: { watch: () => NEVER } },
      { provide: SubscriptionFormFlowService, useValue: { loadForms: () => of([]) } },
      { provide: MyDayStore, useValue: { refresh } },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const http = TestBed.inject(HttpTestingController);
  const fixture = ranked
    ? TestBed.createComponent(RankedMajorEventSubscription)
    : TestBed.createComponent(MajorEventSubscription);
  const root: HTMLElement = fixture.nativeElement;
  const request = (operation: string) =>
    http.expectOne((req) => req.url === '/api/graphql' && req.body.query.includes(operation), operation);
  fixture.detectChanges();
  request('query PublicMajorEventSubscriptionPage').flush({
    data: {
      publicMajorEventSubscriptionPage: {
        majorEvent,
        events,
        subscriptionSummaries: events.map((event) => ({ eventId: event.id, hasAvailableSlots: true })),
      },
    },
  });
  request('query CurrentUserMajorEventSubscription(').flush({
    data: { currentUserMajorEventSubscription: subscription },
  });
  await fixture.whenStable();

  async function click(label: string, container: ParentNode = root) {
    const button = [...container.querySelectorAll('button')].find((item) => item.textContent.includes(label));
    if (!button) throw new Error('Botão ausente: ' + label);
    expect(button.disabled).toBe(false);
    button.click();
    await fixture.whenStable();
  }

  async function openReview() {
    await click(ranked ? 'Continuar' : 'Revisar troca');
    const summary = currentDialog();
    expect(summary.textContent).toContain('Estudante');
    expect(summary.textContent).not.toContain('R$');
    expect(summary.textContent).toContain(target.name);
    expect(summary.textContent).toContain(automatic.name);
    expect(summary.textContent).toContain(retained.name);
    expect(summary.textContent).not.toContain(source.name);
    await click('Revisar troca', summary);
    return request('query ReviewMajorSwitch');
  }

  await click('Continuar para eventos');
  if (fixture.componentInstance instanceof RankedMajorEventSubscription) {
    fixture.componentInstance.store.desiredCourses.set(1);
    fixture.componentInstance.store.desiredLectures.set(1);
    await click('Ordenar preferências');
  }
  return {
    source,
    target,
    automatic,
    retained,
    subscription,
    http,
    navigate,
    refresh,
    request,
    fixture,
    click,
    openReview,
  };
}

describe.each([false, true])('confirmed registration recovery, ranked=%s', (ranked) => {
  afterEach(() => {
    TestBed.inject(MatDialog).closeAll();
    TestBed.inject(HttpTestingController).verify();
  });

  it('keeps paid and automatic choices and sends only a fresh, explicitly approved allocation', async () => {
    const {
      source,
      target,
      automatic,
      retained,
      subscription,
      http,
      navigate,
      refresh,
      request,
      fixture,
      click,
      openReview,
    } = await setup(ranked);
    const review = await openReview();
    const input = review.request.body.variables.input;
    expect(input).toMatchObject({
      fromEventId: source.id,
      majorEventId: 'major',
      paymentTier: 'Estudante',
      imageLicenseAgreementAccepted: true,
    });
    expect([...input.selectedEventIds].sort()).toEqual([automatic.id, target.id, retained.id].sort());
    if (ranked) {
      expect(input).toMatchObject({ desiredCourses: 1, desiredUncategorized: 1, desiredLectures: 1 });
    } else {
      expect(input).not.toHaveProperty('desiredCourses');
    }
    const offer = { revision: 'offer-1', ranked, leaving: [source], joining: [target] };
    review.flush({ data: { reviewMajorSwitch: offer } });
    await fixture.whenStable();
    const dialog = currentDialog();
    expect(dialog.textContent).toContain(source.name);
    expect(dialog.textContent).toContain(target.name);
    expect(dialog.textContent).not.toContain(automatic.name);
    expect(dialog.textContent).not.toContain(retained.name);
    await click('Manter como está', dialog);
    http.expectNone((req) => req.body.query.includes('mutation'));
    expect(navigate).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();

    const fresh = await openReview();
    expect(fresh.request.body.variables.input).toEqual(input);
    fresh.flush({ data: { reviewMajorSwitch: { ...offer, revision: 'offer-2' } } });
    await fixture.whenStable();
    await click('Confirmar troca', currentDialog());
    const mutation = request(
      ranked
        ? 'mutation UpsertCurrentUserRankedMajorEventSubscription'
        : 'mutation UpsertCurrentUserMajorEventSubscription',
    );
    expect(mutation.request.body.variables).toEqual({
      ...input,
      formResponses: [],
      reviewRevision: 'offer-2',
      confirmRankedSwap: ranked,
    });
    expect(navigate).not.toHaveBeenCalled();
    mutation.flush({
      data: {
        upsertCurrentUserMajorEventSubscription: { ...subscription, selectedEvents: [automatic, target, retained] },
      },
    });
    await fixture.whenStable();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/my-day'], { replaceUrl: true });
  });
});
