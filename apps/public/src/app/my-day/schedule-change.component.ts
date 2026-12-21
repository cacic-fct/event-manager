import { Component, computed, inject, input, output, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import type { ScheduleChange } from '@cacic-fct/event-manager-public-contracts';
import { TwemojiComponent } from '@cacic-fct/shared-angular';
import { ScheduleSessionComponent, scheduleChangeLabels } from './schedule-session.component';
import { firstValueFrom } from 'rxjs';
import { requiresSwitch, ScheduleSwitchService } from './schedule-switch';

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
  readonly reviewed = output();
  readonly savingReview = signal(false);
  readonly reviewError = signal('');
  readonly requiresSwitch = requiresSwitch;

  async acknowledge() {
    if (this.savingReview()) return;
    this.savingReview.set(true);
    this.reviewError.set('');
    try {
      await firstValueFrom(this.api.acknowledge(this.change()));
      this.reviewed.emit();
      this.api.refreshSchedule();
    } catch {
      this.reviewError.set('Não foi possível confirmar a leitura. Tente novamente.');
    } finally {
      this.savingReview.set(false);
    }
  }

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
