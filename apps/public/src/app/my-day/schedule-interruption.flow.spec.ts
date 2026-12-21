import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { AuthService } from '@cacic-fct/shared-angular/auth';
import { firstValueFrom, of } from 'rxjs';
import { NetworkStatusService } from '../shared/network-status.service';
import { RealtimeInvalidationService } from '../shared/realtime-invalidation.service';
import { ScheduleSwitchService } from './schedule-switch';
import { ScheduleInterruptionFlow } from './schedule-interruption.flow';

describe('ScheduleInterruptionFlow', () => {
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
