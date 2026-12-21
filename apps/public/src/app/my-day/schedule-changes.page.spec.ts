import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { ScheduleChange } from '@cacic-fct/event-manager-public-contracts';
import { AuthService } from '@cacic-fct/shared-angular/auth';
import { type Observable, of, throwError } from 'rxjs';
import { NetworkStatusService } from '../shared/network-status.service';
import { graphqlError } from '../shared/rate-limit-error';
import { ScheduleChangesPage } from './schedule-changes.page';
import { ScheduleSwitchService } from './schedule-switch';

describe('ScheduleChangesPage', () => {
  const notice: ScheduleChange = {
    event: { id: 'event', name: 'Oficina' },
    kind: 'LOCATION',
    revision: 'v1',
    confirmed: true,
    ranked: false,
    reviewed: false,
    conflicts: [],
    restriction: 'Procure a organização.',
  };

  async function setup() {
    const changes = vi.fn(() => of([notice]));
    const acknowledge = vi.fn<(change: ScheduleChange) => Observable<boolean>>(() => of(true));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { user: () => ({ sub: 'participant' }) } },
        { provide: NetworkStatusService, useValue: { isOnline: () => true } },
        {
          provide: ScheduleSwitchService,
          useValue: { changes, acknowledge, needsSwitch: () => false, refreshSchedule: vi.fn() },
        },
      ],
    });
    const fixture = TestBed.createComponent(ScheduleChangesPage);
    await fixture.whenStable();
    const page: HTMLElement = fixture.nativeElement;
    const acknowledgeNotice = () => page.querySelector<HTMLButtonElement>('button')?.click();
    return { fixture, page, changes, acknowledge, acknowledgeNotice };
  }

  it('loads the newer revision on conflict and requires another confirmation', async () => {
    const { fixture, page, changes, acknowledge, acknowledgeNotice } = await setup();
    const updated = { ...notice, revision: 'v2' };
    acknowledge.mockReturnValueOnce(
      throwError(() => graphqlError([{ message: 'Stale', extensions: { originalError: { statusCode: 409 } } }])),
    );
    changes.mockReturnValueOnce(of([updated]));

    acknowledgeNotice();
    await fixture.whenStable();
    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(changes).toHaveBeenCalledTimes(2);
    expect(page.querySelector('[role="status"]')?.textContent).toContain('Confira o aviso atualizado');
    expect(document.activeElement).toBe(page.querySelector('h2'));

    changes.mockReturnValueOnce(of([{ ...updated, reviewed: true }]));
    acknowledgeNotice();
    await fixture.whenStable();
    expect(acknowledge).toHaveBeenLastCalledWith(updated);
    const continueLink = [...page.querySelectorAll('a')].find((link) => link.textContent?.trim() === 'Continuar');
    expect(continueLink).toBeDefined();
    expect(document.activeElement).toBe(continueLink);
    expect(page.querySelector('[role="status"]')).toBeNull();
  });

  it('keeps the current notice available for retry after a transient failure', async () => {
    const { fixture, page, changes, acknowledge, acknowledgeNotice } = await setup();
    acknowledge.mockReturnValueOnce(throwError(() => new Error('Offline')));
    acknowledgeNotice();
    await fixture.whenStable();
    expect(changes).toHaveBeenCalledTimes(1);
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('Tente novamente');
    expect(page.querySelector('button')?.disabled).toBe(false);
  });
});
