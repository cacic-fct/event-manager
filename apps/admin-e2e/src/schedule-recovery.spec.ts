import type { Page } from '@playwright/test';
import { Permission } from '@cacic-fct/shared-permissions';
import {
  adminE2ECriticalFlowPermissions,
  authenticatedAdminUserFixture,
  createAdminE2EEvent,
  mockAdminApi,
  preventSilentSso,
} from './support/admin-e2e-fixtures';
import { expect, test } from './support/e2e-test';

const settings = '/admin/event-workspace/event/event-1/settings';

async function openSettings(page: Page, permissions = [...adminE2ECriticalFlowPermissions, Permission.Event.Delete]) {
  await preventSilentSso(page);
  await mockAdminApi(page, { user: authenticatedAdminUserFixture(), permissions });

  const start = new Date();
  start.setUTCDate(start.getUTCDate() + 7);
  start.setUTCHours(16, 0, 0, 0);
  const at = (hours: number) => new Date(+start + hours * 3_600_000).toISOString();
  const source = createAdminE2EEvent({ startDate: at(0), endDate: at(2), locationName: 'Sala A' });
  const target = createAdminE2EEvent({ id: 'target', name: 'Oficina de testes', startDate: at(3), endDate: at(5) });
  const previews: Record<string, unknown>[] = [];
  const mutations: Record<string, unknown>[] = [];
  const impacts: Record<string, unknown>[] = [];
  await page.route('**/api/graphql', async (route) => {
    const { query, variables } = route.request().postDataJSON() as {
      query: string;
      variables: Record<string, unknown>;
    };
    const reply = (data: object) => route.fulfill({ json: { data } });
    if (query.includes('query GetEvent(')) return reply({ event: source });
    if (query.includes('query ListEvents(')) return reply({ events: [source, target] });
    if (query.includes('query ListEventDrafts(')) return reply({ eventDrafts: [] });
    if (query.includes('query PreviewImpact(')) {
      impacts.push(variables);
      const proposed = {
        startDate: at(0),
        endDate: at(2),
        conflicts: 4,
        newConflicts: 2,
        resolved: 0,
        rooms: ['Mesa redonda'],
        speakers: [],
      };
      return reply({
        impact: {
          participants: 10,
          pending: 1,
          sessions: 1,
          scoped: true,
          warnings: [],
          scenarios: [
            proposed,
            { ...proposed, startDate: at(1), endDate: at(3), conflicts: 1, newConflicts: 0, rooms: [] },
          ],
        },
      });
    }
    const plan = {
      name: source.name,
      replacementName: target.name,
      replacementStart: target.startDate,
      total: 7,
      moving: 5,
      blocked: [{ reason: 'Sem convite', count: 2 }],
    };
    if (query.includes('query PreviewEventCancellation(')) {
      previews.push(variables);
      return reply({ result: { ...plan, revision: 'review-' + previews.length } });
    }
    if (query.includes('mutation CancelEvent(')) {
      mutations.push(variables);
      if (mutations.length === 1) {
        return route.fulfill({ json: { errors: [{ message: 'A lista mudou. Simule o cancelamento novamente.' }] } });
      }
      return reply({ result: { ...plan, revision: variables['revision'] } });
    }
    if (query.includes('mutation UpdateEvent(') || query.includes('mutation DeleteEvent(')) {
      mutations.push(variables);
    }
    return route.fallback();
  });
  await page.goto(settings);
  await expect(page.getByRole('heading', { name: 'Editar evento' })).toBeVisible();
  return { previews, mutations, impacts };
}

test('keeps the replacement visible through review and requires fresh approval after a conflict', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { previews, mutations } = await openSettings(page);
  await page.getByRole('button', { name: 'Mais ações' }).click();
  await page.getByRole('menuitem', { name: 'Cancelar atividade' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'Transferir inscrições' }).check();
  const review = dialog.getByRole('button', { name: 'Revisar cancelamento' });
  await expect(review).toBeDisabled();
  await dialog.getByRole('button', { name: 'Escolher' }).click();
  await dialog.getByRole('button', { name: 'Selecionar Oficina de testes' }).click();
  await dialog.getByRole('checkbox', { name: 'Transferir mesmo sem vagas' }).check();
  await review.click();
  const confirm = dialog.getByRole('button', { name: 'Confirmar cancelamento' });
  await expect(confirm).toBeFocused();
  await expect(dialog.getByText('Oficina de testes', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Sem convite')).toBeVisible();
  await expect(dialog.getByRole('alert')).toContainText('exceder o limite de vagas');
  const choice = { id: 'event-1', replacementId: 'target', forceSlots: true };
  expect(previews).toEqual([choice]);
  expect(mutations).toEqual([]);
  await confirm.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('A lista mudou');
  await expect(review).toBeFocused();
  await expect(confirm).toHaveCount(0);
  await review.click();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/Atividade cancelada. Inscrições transferidas: 5/)).toBeVisible();
  expect(mutations).toEqual([
    { ...choice, revision: 'review-1' },
    { ...choice, revision: 'review-2' },
  ]);
});

test('simulates the unsaved form, applies a suggestion and undoes it without publishing', async ({ page }) => {
  const { impacts, mutations } = await openSettings(page);
  const start = page.locator('input[formControlName="startDate"]');
  const original = await start.inputValue();
  const name = page.locator('input[formControlName="name"]');
  await name.fill('Oficina atualizada');
  const simulate = page.getByRole('button', { name: 'Simular impacto' });
  await simulate.click();
  await expect(page.getByText('Comparação limitada às suas permissões.')).toBeVisible();
  await expect(page.getByText(/Mesma sala que Mesa redonda/)).toBeVisible();
  expect(impacts).toMatchObject([{ id: 'event-1', input: { name: 'Oficina atualizada' } }]);
  await page.getByRole('button', { name: /Usar .*1 com conflito/ }).click();
  await expect(start).not.toHaveValue(original);
  await expect(simulate).toBeFocused();
  await page.getByRole('button', { name: 'Desfazer' }).click();
  await expect(start).toHaveValue(original);
  await expect(name).toHaveValue('Oficina atualizada');
  expect(mutations).toEqual([]);
});

test('keeps participation data and cancellation out of reach without registration read access', async ({ page }) => {
  const permissions = [...adminE2ECriticalFlowPermissions, Permission.Event.Delete].filter(
    (permission) => permission !== Permission.Subscription.Read,
  );
  const { previews, impacts, mutations } = await openSettings(page, permissions);
  await page.getByRole('button', { name: 'Mais ações' }).click();
  await expect(page.getByRole('menuitem', { name: 'Excluir' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Cancelar atividade' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Simular impacto' })).toHaveCount(0);
  expect([...previews, ...impacts, ...mutations]).toEqual([]);
});
