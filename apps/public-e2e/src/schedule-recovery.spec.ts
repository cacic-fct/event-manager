import type { Page } from '@playwright/test';
import type { ScheduleChange } from '@cacic-fct/event-manager-public-contracts/types';
import { createPublicEvent, publicFixtureDateFromNow } from '@cacic-fct/event-manager-public-testing';
import { expect, test } from './support/e2e-test';
import { mockInformation } from './support/unified-information.fixture';

function changedActivity(): ScheduleChange {
  return {
    event: {
      id: 'original',
      name: 'Oficina de redes',
      startDate: publicFixtureDateFromNow(3, 17),
      endDate: publicFixtureDateFromNow(3, 18),
      locationName: 'Sala nova',
    },
    kind: 'MOVED',
    revision: 'schedule-1',
    reviewed: false,
    confirmed: true,
    ranked: false,
    previousStart: publicFixtureDateFromNow(3, 14),
    previousEnd: publicFixtureDateFromNow(3, 15),
    previousLocation: 'Sala antiga',
    replacementId: 'alternative',
    conflicts: [{ id: 'other', name: 'Palestra de abertura' }],
  };
}

async function scheduleApi(page: Page, change: ScheduleChange) {
  await mockInformation(page);
  const target = createPublicEvent({
    name: 'Oficina de sistemas',
    id: 'alternative',
    startDate: publicFixtureDateFromNow(4, 14),
    endDate: publicFixtureDateFromNow(4, 16),
    latitude: null,
    longitude: null,
    locationName: 'Laboratório 2',
    locationDescription: null,
    isOnlineAttendanceAllowed: false,
  });
  const reviews: Record<string, unknown>[] = [];
  const writes: Record<string, unknown>[] = [];
  let pending = [change];
  await page.route('**/api/graphql', async (route) => {
    const { query, variables } = route.request().postDataJSON();
    const reply = (data: object) => route.fulfill({ json: { data } });
    if (query.includes('query CurrentUserScheduleChanges')) return reply({ currentUserScheduleChanges: pending });
    if (query.includes('query CurrentUserMyDay')) {
      return reply({
        currentUserMyDay: {
          generatedAt: new Date().toISOString(),
          selectedDate: variables.date,
          minimumDate: publicFixtureDateFromNow(-30).slice(0, 10),
          hasContent: true,
          changes: pending,
          laterEvents: [],
          attention: [],
          weather: [],
        },
      });
    }
    if (query.includes('query ScheduleAlternatives')) {
      return reply({ scheduleAlternatives: [{ name: target.name, events: [target] }] });
    }
    if (query.includes('query PublicEventPage')) {
      return reply({
        publicEvent: target,
        publicEventSubscriptionSummary: { eventId: target.id, hasAvailableSlots: true },
        publicEventWeather: null,
        currentUserEventSubscription: null,
        currentUserEventAttendance: null,
      });
    }
    if (query.includes('query CurrentUserEventForms')) return reply({ currentUserEventForms: [] });
    if (query.includes('query ReviewStandaloneSwitch')) {
      reviews.push(variables);
      return reply({
        reviewStandaloneSwitch: {
          revision: 'offer-' + reviews.length,
          ranked: false,
          leaving: [change.event],
          joining: [target],
        },
      });
    }
    if (query.includes('mutation SubscribeCurrentUserStandaloneEvent')) {
      writes.push(variables);
      pending = [];
      return reply({ subscribeCurrentUserStandaloneEvent: { id: target.id } });
    }
    if (query.includes('mutation AcknowledgeScheduleChange')) {
      writes.push(variables);
      if (writes.length === 1) {
        pending = [{ ...change, revision: 'schedule-2', event: { ...change.event, locationName: 'Auditório' } }];
        return route.fulfill({
          json: { errors: [{ message: 'A programação mudou.', extensions: { originalError: { statusCode: 409 } } }] },
        });
      }
      pending = pending.map((item) => ({ ...item, reviewed: true }));
      return reply({ acknowledgeScheduleChange: true });
    }
    return route.fallback();
  });
  return { target, reviews, writes };
}

test('retains the seat on dismissal and only sends the explicitly reconfirmed allocation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const change = changedActivity();
  const { target, reviews, writes } = await scheduleApi(page, change);
  await page.goto('/app/schedule-changes');
  await expect(page.getByRole('heading', { name: 'Novo horário' })).toBeVisible();
  await expect(page.getByText('Sala antiga')).toBeVisible();
  await expect(page.getByText('Palestra de abertura')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar leitura' })).toHaveCount(0);
  await page.getByRole('link', { name: /Indicação da organização/ }).click();
  await expect(page).toHaveURL(/\/app\/event\/alternative\?trocar=original&alternativa=alternative/);
  const review = page.getByRole('button', { name: 'Revisar troca' });
  await review.click();
  const dialog = page.getByRole('dialog', { name: 'Confirmar troca de atividades?' });
  await expect(dialog.getByText(change.event.name)).toBeVisible();
  await expect(dialog.getByText(target.name)).toBeVisible();
  await dialog.getByRole('button', { name: 'Manter como está' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
  await review.click();
  await dialog.getByRole('button', { name: 'Confirmar troca' }).click();
  await expect(page).toHaveURL(/\/app\/my-day$/);
  await expect(page.getByRole('heading', { name: 'Nada marcado para este dia' })).toBeVisible();
  const ids = { eventId: target.id, fromEventId: change.event.id };
  expect(reviews).toEqual([ids, ids]);
  expect(writes).toMatchObject([{ ...ids, reviewRevision: 'offer-2' }]);
});

test('reloads a stale notice and returns focus to the new content before accepting a second acknowledgement', async ({
  page,
}) => {
  const change = {
    ...changedActivity(),
    kind: 'LOCATION' as const,
    conflicts: [],
    restriction: 'Inscrições encerradas.',
  };
  const { writes } = await scheduleApi(page, change);
  await page.goto('/app/schedule-changes?atividade=original');
  const acknowledge = page.getByRole('button', { name: 'Confirmar leitura' });
  await expect(page.getByText('Sala nova')).toBeVisible();
  await acknowledge.click();
  await expect(page.getByText(/Confira o aviso atualizado/)).toBeVisible();
  await expect(page.getByText('Auditório')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Novo local' })).toBeFocused();
  expect(writes).toEqual([{ eventId: change.event.id, revision: change.revision }]);
  await acknowledge.press('Enter');
  await expect(page.getByText('Tudo em dia.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Continuar' })).toBeFocused();
  expect(writes).toEqual([
    { eventId: change.event.id, revision: change.revision },
    { eventId: change.event.id, revision: 'schedule-2' },
  ]);
});
