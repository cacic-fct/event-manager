import { AuthService } from '@cacic-fct/shared-angular/auth';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import type { PublicEvent } from '@cacic-fct/event-manager-public-contracts';
import { requiresSwitch, prepareRecoverySelection, ScheduleSwitchService } from './schedule-switch';

describe('schedule switch', () => {
  it('keeps unresolved registrations mandatory even if an earlier notice was acknowledged', () => {
    const item = {
      kind: 'MOVED' as const,
      revision: 'r',
      reviewed: true,
      event: { id: 'e', name: 'Oficina' },
      confirmed: true,
      ranked: false,
      conflicts: [],
    };
    expect(requiresSwitch(item)).toBe(true);
    expect(requiresSwitch({ ...item, kind: 'CANCELED' })).toBe(true);
    expect(requiresSwitch({ ...item, kind: 'REPLACED' })).toBe(false);
    expect(requiresSwitch({ ...item, kind: 'REPLACED', conflicts: [item.event] })).toBe(true);
    expect(requiresSwitch({ ...item, restriction: 'Inscrições encerradas' })).toBe(false);
  });

  it('prefills every session of a suggested group and leaves unrelated choices editable', () => {
    const events = [
      { id: 'b', eventGroupId: 'original' },
      { id: 'c', eventGroupId: 'replacement' },
      { id: 'd', eventGroupId: 'replacement' },
      { id: 'other' },
      { id: 'automatic' },
    ] as PublicEvent[];
    const selection = new Set(['a', 'b', 'other', 'automatic']);
    prepareRecoverySelection(selection, events, new Set(['automatic']), {
      fromEventId: 'a',
      sourceGroupId: 'original',
      suggestion: 'd',
    });
    expect(selection).toEqual(new Set(['other', 'automatic', 'c', 'd']));
  });

  it('defers a full major-event swap for this revision and persists an informational acknowledgement', () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { user: () => ({ sub: 'participant' }) } },
      ],
    });
    const api = TestBed.inject(ScheduleSwitchService);
    const http = TestBed.inject(HttpTestingController);
    const change = {
      kind: 'CANCELED' as const,
      revision: 'r1',
      reviewed: false,
      event: { id: 'event', name: 'Oficina' },
      majorEventId: 'major',
      confirmed: true,
      ranked: true,
      conflicts: [],
    };
    expect(api.needsSwitch(change)).toBe(true);
    api.defer(change);
    expect(api.needsSwitch(change)).toBe(false);
    expect(api.needsSwitch({ ...change, revision: 'r2' })).toBe(true);

    const acknowledged = vi.fn();
    api.acknowledge({ ...change, kind: 'LOCATION' }).subscribe(acknowledged);
    const request = http.expectOne('/api/graphql');
    expect(request.request.body.variables).toEqual({ eventId: 'event', revision: 'r1' });
    request.flush({ data: { acknowledgeScheduleChange: true } });
    expect(acknowledged).toHaveBeenCalledWith(true);
    http.verify();
  });

  it('expires a failed lookup pause after one minute and clears both kinds of deferral on account change', () => {
    let owner = 'first';
    TestBed.configureTestingModule({
      providers: [{ provide: AuthService, useValue: { user: () => ({ sub: owner }) } }],
    });
    const api = TestBed.inject(ScheduleSwitchService);
    const change = {
      kind: 'MOVED' as const,
      revision: 'revision',
      reviewed: false,
      event: { id: 'activity', name: 'Oficina' },
      confirmed: true,
      ranked: false,
      conflicts: [],
    };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      api.defer();
      clock.mockReturnValue(60_999);
      expect(api.interruptionsPaused()).toBe(true);
      clock.mockReturnValue(61_000);
      expect(api.interruptionsPaused()).toBe(false);
      expect(api.needsSwitch(change)).toBe(true);
      api.defer(change);
      api.defer();
      expect(api.needsSwitch(change)).toBe(false);
      owner = 'second';
      expect(api.interruptionsPaused()).toBe(false);
      expect(api.needsSwitch(change)).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([true, false])('only forwards the server allocation after explicit confirmation (%s)', (accepted) => {
    const open = vi.fn(() => ({ afterClosed: () => of(accepted) }));
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: MatDialog, useValue: { open } }],
    });
    const api = TestBed.inject(ScheduleSwitchService);
    const http = TestBed.inject(HttpTestingController);
    const submit = vi.fn();
    const input = { fromEventId: 'a', majorEventId: 'major', selectedEventIds: ['b'] };
    api.reviewMajor(input).subscribe(submit);
    const request = http.expectOne('/api/graphql');
    expect(request.request.body.variables).toEqual({ input });
    const review = { ranked: true, revision: 'current', leaving: [{ id: 'a' }], joining: [{ id: 'b' }] };
    request.flush({ data: { reviewMajorSwitch: review } });
    expect(open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ data: review }));
    if (accepted) expect(submit).toHaveBeenCalledWith(review);
    else expect(submit).not.toHaveBeenCalled();
    http.verify();
  });
});
