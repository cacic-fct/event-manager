import { Component, computed, inject, input } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import type { ScheduleChange } from '@cacic-fct/event-manager-public-contracts';
import { TwemojiComponent } from '@cacic-fct/shared-angular';
import { ScheduleSessionComponent, scheduleChangeLabels } from './schedule-session.component';
import { ScheduleSwitchService } from './schedule-switch';

@Component({
  selector: 'app-schedule-change',
  imports: [
    MatButtonModule,
    MatIconModule,
    MatProgressBarModule,
    RouterLink,
    TwemojiComponent,
    ScheduleSessionComponent,
  ],
  templateUrl: './schedule-change.component.html',
  styleUrl: './schedule-change.component.css',
})
export class ScheduleChangeComponent {
  private readonly api = inject(ScheduleSwitchService);
  readonly change = input.required<ScheduleChange>();
  readonly labels = scheduleChangeLabels;
  readonly registration = computed(() => [
    '/major-event',
    this.change().majorEventId,
    this.change().ranked ? 'ranked-subscription' : 'subscription',
  ]);
  readonly options = rxResource({
    params: () => (this.change().confirmed && !this.change().restriction ? this.change() : undefined),
    stream: ({ params }) => this.api.alternatives(params),
  });
}
