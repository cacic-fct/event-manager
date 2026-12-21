import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { expect, userEvent, within } from 'storybook/test';
import { of } from 'rxjs';
import { GraphqlHttpService } from '../../graphql/graphql-http.service';
import { EventApiService } from '../../graphql/event-api.service';
import { EventCancellationDialog } from './event-cancellation-dialog';

const target = {
  id: 'replacement',
  name: 'Robótica, turma B',
  emoji: '🛠️',
  startDate: '2032-09-10T18:00:00Z',
  endDate: '2032-09-10T19:00:00Z',
};
export default {
  title: 'Admin/Event Management/Cancellation',
  component: EventCancellationDialog,
  decorators: [
    applicationConfig({
      providers: [
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            id: 'old',
            name: 'Robótica, turma A',
            emoji: '🤖',
            startDate: '2032-09-10T14:00:00Z',
            canMove: true,
          },
        },
        { provide: MatDialogRef, useValue: { close: () => undefined } },
        { provide: EventApiService, useValue: { listEvents: () => of([target]) } },
        {
          provide: GraphqlHttpService,
          useValue: {
            request: (_query: string, variables: { replacementId?: string }) =>
              of({
                result: {
                  revision: 'review',
                  total: 18,
                  moving: variables.replacementId ? 15 : 0,
                  replacementName: variables.replacementId ? target.name : null,
                  replacementStart: target.startDate,
                  blocked: variables.replacementId
                    ? [{ reason: 'Sem vagas', count: 3 }]
                    : [{ reason: 'Sem substituto', count: 18 }],
                },
              }),
          },
        },
      ],
    }),
  ],
} satisfies Meta<EventCancellationDialog>;

export const Review: StoryObj<EventCancellationDialog> = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Revisar cancelamento' }));
    await expect(canvas.getByText('18')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Confirmar cancelamento' })).toHaveFocus();
    await userEvent.click(canvas.getByRole('button', { name: 'Voltar' }));
    await expect(canvas.getByRole('button', { name: 'Revisar cancelamento' })).toHaveFocus();
  },
};
export const WithReplacement: StoryObj<EventCancellationDialog> = {};
