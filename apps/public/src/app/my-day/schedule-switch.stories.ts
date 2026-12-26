import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { ScheduleSwitchDialog } from './schedule-switch';

export default {
  component: ScheduleSwitchDialog,
  title: 'Public/Discovery/Confirm switch',
  decorators: [
    applicationConfig({
      providers: [
        { provide: MatDialogRef, useValue: { close: () => undefined } },
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            ranked: true,
            leaving: [{ id: 'a', emoji: '🤖', name: 'Robótica, turma A', startDate: '2030-04-03T18:00:00Z' }],
            joining: [{ id: 'b', emoji: '🤖', name: 'Robótica, turma B', startDate: '2030-04-03T20:00:00Z' }],
          },
        },
      ],
    }),
  ],
} satisfies Meta<ScheduleSwitchDialog>;

export const Ranked: StoryObj<ScheduleSwitchDialog> = {};
