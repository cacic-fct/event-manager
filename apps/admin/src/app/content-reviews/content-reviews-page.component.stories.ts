import { provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { http, HttpResponse } from 'msw';
import { NEVER } from 'rxjs';
import { RealtimeApiService } from '../graphql/realtime-api.service';
import { ContentReviewsApi, type ContentReviewPage } from './content-reviews-api.service';
import { ContentReviewsPageComponent } from './content-reviews-page.component';

const queue: ContentReviewPage = {
  hasNextPage: false,
  groups: [
    {
      id: 'workshop',
      revision: 1,
      updatedAt: new Date().toISOString(),
      targetName: 'Oficina de introdução ao Python',
      isProfile: false,
      items: [
        {
          key: 'slides',
          authorName: 'Marina Souza',
          authorEditingBlocked: true,
          fields: [],
          beforeMaterial: { title: 'Slides da oficina', url: 'https://example.org/introducao/arquivo' },
          afterMaterial: {
            title: 'Slides revisados da oficina',
            url: 'https://example.org/introducao/slides',
            releaseAfterEvent: true,
          },
        },
        {
          key: 'exercises',
          authorName: 'Ana Mota',
          authorEditingBlocked: false,
          fields: [],
          beforeMaterial: null,
          afterMaterial: { title: 'Exercícios para praticar', url: 'https://example.org/introducao/exercicios' },
        },
        {
          key: 'reading',
          authorName: 'Marina Souza',
          fields: [],
          beforeMaterial: { title: 'Leitura complementar', url: 'https://example.org/introducao/leitura' },
          afterMaterial: null,
        },
      ],
    },
  ],
};

const meta: Meta<ContentReviewsPageComponent> = {
  title: 'Admin/Revisão de conteúdo',
  component: ContentReviewsPageComponent,
  decorators: [applicationConfig({ providers: [provideRouter([])] })],
};
export default meta;
type Story = StoryObj<ContentReviewsPageComponent>;

function mockQueue(page: ContentReviewPage, decisionError?: string) {
  let groups = page.groups;
  return applicationConfig({
    providers: [
      { provide: RealtimeApiService, useValue: { watchContentReviews: () => NEVER } },
      {
        provide: ContentReviewsApi,
        useValue: {
          list: async () => ({ ...page, groups }),
          blockEditing: async (group: { id: string }, key: string | null) => {
            groups = groups.map((current) => {
              if (current.id !== group.id) return current;
              if (key === null) return { ...current, profileEditingBlocked: true };
              return {
                ...current,
                items: current.items.map((item) => (item.key === key ? { ...item, authorEditingBlocked: true } : item)),
              };
            });
          },
          decide: async (group: { id: string }, keys: string[]) => {
            if (decisionError) throw new Error(decisionError);
            groups = groups
              .map((current) =>
                current.id === group.id
                  ? { ...current, items: current.items.filter(({ key }) => !keys.includes(key)) }
                  : current,
              )
              .filter(({ items }) => items.length > 0);
          },
        },
      },
    ],
  });
}

export const Materials: Story = { decorators: [mockQueue(queue)] };

const photo = 'https://lh3.googleusercontent.com/a/storybook-lecturer';
const photoHandler = http.get(
  photo,
  () =>
    new HttpResponse(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="lavender"/><circle cx="50" cy="35" r="21" fill="slateblue"/><circle cx="50" cy="100" r="38" fill="slateblue"/></svg>',
      { headers: { 'Content-Type': 'image/svg+xml' } },
    ),
);

const lecturerQueue: ContentReviewPage = {
  hasNextPage: false,
  groups: [
    {
      id: 'profile',
      revision: 1,
      updatedAt: new Date().toISOString(),
      targetName: 'Marina Souza',
      isProfile: true,
      profileEditingBlocked: false,
      items: [
        {
          key: 'photo',
          authorName: 'Marina Souza',
          fields: [{ key: 'photo', before: 'Oculta', after: photo }],
          beforeMaterial: null,
          afterMaterial: null,
        },
        {
          key: 'biography',
          authorName: 'Marina Souza',
          fields: [
            {
              key: 'biography',
              before: 'Docente na Unesp.',
              after: 'Docente na Unesp e pesquisadora em ciência de dados.',
            },
          ],
          beforeMaterial: null,
          afterMaterial: null,
        },
      ],
    },
  ],
};

export const LecturerProfile: Story = {
  parameters: { msw: { handlers: [photoHandler] } },
  decorators: [mockQueue(lecturerQueue)],
};

export const LecturerProfileDecisionError: Story = {
  parameters: { msw: { handlers: [photoHandler] } },
  decorators: [mockQueue(lecturerQueue, 'A fila mudou. Atualize a página antes de revisar.')],
};

export const Empty: Story = { decorators: [mockQueue({ hasNextPage: false, groups: [] })] };
