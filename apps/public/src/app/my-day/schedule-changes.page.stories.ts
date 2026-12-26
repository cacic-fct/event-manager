import { provideRouter } from '@angular/router';
import { AuthService } from '@cacic-fct/shared-angular/auth';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { of } from 'rxjs';
import { NetworkStatusService } from '../shared/network-status.service';
import { ScheduleChangesPage } from './schedule-changes.page';
import { ScheduleSwitchService } from './schedule-switch';

const story = (kind: 'MOVED' | 'CANCELED' | 'REPLACED') =>
  applicationConfig({
    providers: [
      provideRouter([]),
      { provide: AuthService, useValue: { user: () => ({ sub: 'participant' }) } },
      { provide: NetworkStatusService, useValue: { isOnline: () => true } },
      {
        provide: ScheduleSwitchService,
        useValue: {
          changes: () =>
            of([
              {
                revision: 'v1',
                kind,
                reviewed: false,
                confirmed: true,
                ranked: true,
                majorEventId: 'major',
                event: {
                  id: 'current',
                  emoji: '🤖',
                  name: 'Oficina de robótica',
                  locationName: 'Laboratório 2',
                  startDate: '2030-04-03T18:00:00Z',
                  endDate: '2030-04-03T19:00:00Z',
                },
                previousStart: '2030-04-03T16:00:00Z',
                previousEnd: '2030-04-03T17:00:00Z',
                previousName: kind === 'REPLACED' ? 'Introdução à robótica' : null,
                previousLocation: 'Laboratório 1',
                conflicts:
                  kind === 'CANCELED'
                    ? []
                    : [{ id: 'other', emoji: '💾', name: 'Banco de dados', startDate: '2030-04-03T18:00:00Z' }],
              },
            ]),
          needsSwitch: () => true,
          refreshSchedule: () => undefined,
          alternatives: () =>
            of([
              {
                name: 'Oficina de robótica, turma B',
                events: [
                  {
                    id: 'other-group',
                    emoji: '🤖',
                    name: 'Oficina de robótica, turma B',
                    locationName: 'Laboratório 3',
                    startDate: '2030-04-03T20:00:00Z',
                    endDate: '2030-04-03T21:00:00Z',
                  },
                ],
              },
            ]),
        },
      },
    ],
  });

export default {
  component: ScheduleChangesPage,
  title: 'Public/Discovery/Schedule changes',
} satisfies Meta<ScheduleChangesPage>;
type Story = StoryObj<ScheduleChangesPage>;
export const Moved: Story = { decorators: [story('MOVED')] };
export const Canceled: Story = { decorators: [story('CANCELED')] };
export const Transferred: Story = { decorators: [story('REPLACED')] };
