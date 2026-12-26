import { DatePipe } from '@angular/common';
import { Component, input } from '@angular/core';
import { TwemojiComponent } from '@cacic-fct/shared-angular';
import type { ScheduleSession } from '@cacic-fct/event-manager-public-contracts';

@Component({
  selector: 'app-schedule-session',
  imports: [DatePipe, TwemojiComponent],
  template: `
    @let item = event();
    @if (showName() && item.emoji) {
      <lib-twemoji [emoji]="item.emoji" aria-hidden="true" />
    }
    <span>
      @if (showName()) {
        <strong>{{ item.name }}</strong>
      }
      @if (item.startDate) {
        <time [attr.datetime]="item.startDate">
          {{ item.startDate | date: 'dd/MM' }}
          <span class="hours"
            >{{ item.startDate | date: 'HH:mm' }}
            @if (item.endDate) {
              -
              @if ((item.endDate | date: 'yyyyMMdd') !== (item.startDate | date: 'yyyyMMdd')) {
                {{ item.endDate | date: 'd MMM' }},
              }
              {{ item.endDate | date: 'HH:mm' }}
            }
          </span>
        </time>
      }
      @if (item.locationName) {
        <small>{{ item.locationName }}</small>
      }
    </span>
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    lib-twemoji {
      --twemoji-size: 1.85rem;
    }
    :host > span {
      display: grid;
      gap: 0.15rem;
    }
    strong,
    time {
      font: var(--mat-sys-body-large);
      font-weight: 600;
    }
    time {
      font-variant-numeric: tabular-nums;
    }
    .hours {
      display: inline-block;
    }
    small,
    strong + time {
      font: var(--mat-sys-body-medium);
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class ScheduleSessionComponent {
  readonly event = input.required<ScheduleSession>();
  readonly showName = input(true);
}

export const scheduleChangeLabels = {
  MOVED: 'Novo horário',
  LOCATION: 'Novo local',
  REPLACED: 'Inscrição transferida',
  CANCELED: 'Atividade cancelada',
  UNAVAILABLE: 'Atividade indisponível',
};
