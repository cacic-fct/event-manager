import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { AuthService } from '@cacic-fct/shared-angular/auth';
import { firstValueFrom, of, Subject } from 'rxjs';
import type { ScheduleChange } from '@cacic-fct/event-manager-public-contracts';
import { NetworkStatusService } from '../shared/network-status.service';
import { RealtimeInvalidationService } from '../shared/realtime-invalidation.service';
import { ScheduleSwitchService } from './schedule-switch';
import { ScheduleInterruptionFlow } from './schedule-interruption.flow';

describe('ScheduleInterruptionFlow', () => {
  it('ignores late responses after an account switch and groups notices independently of server order', async () => {
    let owner = 'first';
    const pending = new Subject<ScheduleChange[]>();
    const changes = vi.fn(() => pending.asObservable());
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { user: () => ({ sub: owner }), isAuthenticated: () => true } },
        { provide: NetworkStatusService, useValue: { isOnline: () => true } },
        { provide: RealtimeInvalidationService, useValue: {} },
        {
          provide: ScheduleSwitchService,
          useValue: { changes, interruptionsPaused: () => false, needsSwitch: () => false },
        },
      ],
    });
    const flow = TestBed.inject(ScheduleInterruptionFlow);
    const resolve = () => firstValueFrom(flow.resolve({ currentUrl: '/calendar' }));
    const notice: ScheduleChange = {
      event: { id: 'activity', name: 'Oficina' },
      confirmed: false,
      kind: 'LOCATION',
      revision: 'b',
      reviewed: false,
      ranked: false,
      conflicts: [],
    };
    const first = resolve();
    owner = 'second';
    pending.next([notice]);
    await expect(first).resolves.toBeNull();
    const notices = [notice, { ...notice, revision: 'a' }, { ...notice, revision: 'c', reviewed: true }];
    for (const batch of [notices, [...notices].reverse()]) {
      changes.mockReturnValueOnce(of(batch));
      await expect(resolve()).resolves.toMatchObject({ id: 'schedule:a,b', persistent: false });
    }
  });

  it('interrupts for the first unreviewed revision without redirecting away from the review or switch', async () => {
    const changes = vi.fn(() =>
      of([
        { reviewed: true, conflicts: [] },
        { revision: 'change', reviewed: false },
      ]),
    );
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { user: () => ({ sub: 'me' }), isAuthenticated: () => true } },
        { provide: NetworkStatusService, useValue: { isOnline: () => true } },
        { provide: RealtimeInvalidationService, useValue: {} },
        {
          provide: ScheduleSwitchService,
          useValue: {
            changes,
            interruptionsPaused: () => false,
            needsSwitch: (item: { revision?: string }) => item.revision === 'change',
          },
        },
      ],
    });
    const flow = TestBed.inject(ScheduleInterruptionFlow);
    const result = await firstValueFrom(flow.resolve({ currentUrl: '/calendar' }));
    expect(result).toMatchObject({ id: 'schedule:change', persistent: true });
    expect(result && TestBed.inject(Router).serializeUrl(result.target)).toBe('/schedule-changes');
    for (const currentUrl of ['/schedule-changes', '/event/new?trocar=old']) {
      await expect(firstValueFrom(flow.resolve({ currentUrl }))).resolves.toBeNull();
    }
    expect(changes).toHaveBeenCalledTimes(1);
    changes.mockReturnValue(of([{ reviewed: true, conflicts: [] }]));
    await expect(firstValueFrom(flow.resolve({ currentUrl: '/menu' }))).resolves.toBeNull();
  });
});
