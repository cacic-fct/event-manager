import { Service, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '@cacic-fct/shared-angular/auth';
import { map, merge, of } from 'rxjs';
import {
  INTERRUPTION_PRIORITY_ORDERS,
  type InterruptionContext,
  type InterruptionFlow,
} from '../interruption/interruption-flow';
import { NetworkStatusService } from '../shared/network-status.service';
import { RealtimeInvalidationService } from '../shared/realtime-invalidation.service';
import { requiresSwitch, ScheduleSwitchService } from './schedule-switch';

@Service()
export class ScheduleInterruptionFlow implements InterruptionFlow {
  private readonly api = inject(ScheduleSwitchService);
  private readonly router = inject(Router);
  private readonly network = inject(NetworkStatusService);
  private readonly auth = inject(AuthService);
  private readonly realtime = inject(RealtimeInvalidationService);

  changes() {
    return merge(this.realtime.watchCatalog(), this.realtime.watchCurrentUserData(), this.network.watchStatusChanges());
  }

  resolve({ currentUrl }: InterruptionContext) {
    if (
      !this.auth.isAuthenticated() ||
      !this.network.isOnline() ||
      currentUrl.startsWith('/schedule-changes') ||
      /^\/event\/[^/?]+\?.*\btrocar=/.test(currentUrl)
    )
      return of(null);
    const owner = this.auth.user()?.sub;
    return this.api.changes().pipe(
      map((items) => {
        const required = items.find((item) => this.api.needsSwitch(item));
        const pending = required ?? items.find((item) => !item.reviewed && !requiresSwitch(item));
        if (!pending || owner !== this.auth.user()?.sub) return null;
        return {
          id: 'schedule:' + pending.revision,
          persistent: Boolean(required),
          priority: 'NORMAL' as const,
          priorityOrder: INTERRUPTION_PRIORITY_ORDERS.SCHEDULE_CHANGE,
          target: this.router.createUrlTree(['/schedule-changes']),
        };
      }),
    );
  }
}
