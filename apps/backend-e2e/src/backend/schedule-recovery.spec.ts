import { randomUUID } from 'node:crypto';
import { jest } from '@jest/globals';
import { PrismaPg } from '@prisma/adapter-pg';
import { type Prisma, PrismaClient } from '@prisma/client';
import axios from 'axios';
import { CURRENT_USER_MY_DAY_QUERY, type CurrentUserMyDayQuery } from '@cacic-fct/event-manager-public-contracts';
import { Permission } from '@cacic-fct/shared-permissions';
import { loginTestAccount } from '../support/keycloak';
import { getBackendE2eApp } from '../support/test-setup';

// Keep the transactional audit writes real. The search index is outside this HTTP suite,
// and its background retries would race deletion of the per-test audit rows.
jest.unstable_mockModule('../../../backend/src/app/audit-log/audit-log.synchronization', () => ({
  synchronizeAuditLogEntry: jest.fn(),
}));

const describeKeycloak = process.env.KEYCLOAK_BACKED_E2E === 'true' ? describe : describe.skip;
type Session = Awaited<ReturnType<typeof loginTestAccount>>;
type Change = {
  kind: string;
  event: { id: string; name: string };
  revision: string;
  reviewed: boolean;
  confirmed: boolean;
  previousName: string | null;
  conflicts: { id: string }[];
};

const changes = `query {
  result: currentUserScheduleChanges {
    kind revision reviewed confirmed previousName previousStart event { id name } conflicts { id }
  }
}`;
const preview = `query Preview($id: String!, $target: String) {
  result: previewEventCancellation(id: $id, replacementId: $target) {
    total moving revision blocked { reason count }
  }
}`;
const cancel = `mutation Cancel($id: String!, $target: String, $revision: String!) {
  result: cancelEvent(id: $id, replacementId: $target, revision: $revision) { total moving revision }
}`;
const acknowledge = `mutation Read($id: String!, $revision: String!) {
  result: acknowledgeScheduleChange(eventId: $id, revision: $revision)
}`;

async function graphqlData<T>(session: Session, query: string, variables?: Record<string, unknown>): Promise<T> {
  const response = await axios.post<{
    data: T | null;
    errors?: { message: string; extensions: { code: string } }[];
  }>('/api/graphql', { query, variables }, { headers: { Cookie: session.cookie }, validateStatus: () => true });
  expect(response.status).toBe(200);
  const { data, errors } = response.data;
  if (errors) {
    expect(data).toBeNull();
    throw new Error(errors.map((error) => error.extensions.code + ' ' + error.message).join('\n'));
  }
  if (!data) throw new Error('Missing GraphQL result');
  return data;
}

async function graphql<T>(session: Session, query: string, variables?: Record<string, unknown>): Promise<T> {
  return (await graphqlData<{ result: T }>(session, query, variables)).result;
}

describeKeycloak('Schedule changes over HTTP with Keycloak and PostgreSQL', () => {
  let prisma: PrismaClient;
  let organizer: Session;
  let participant: Session;
  let personId: string;
  const eventIds: string[] = [];
  const majorIds: string[] = [];

  beforeAll(async () => {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString || new URL(connectionString).pathname !== '/fct_app_test') {
      throw new Error('Schedule E2E requires the disposable fct_app_test database.');
    }
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
    // Keycloak supplies the identity. No external directory supplies additional audience grants.
    const { AccountManagerGrpcClient } = await import('@cacic-fct/backend/ticketing-testing');
    jest.spyOn(getBackendE2eApp().get(AccountManagerGrpcClient), 'lookupUsersByEmail').mockResolvedValue([]);
    organizer = await loginTestAccount('super-admin');
    participant = await loginTestAccount('professor');
    // Resolve the linked person using the same first request as the public application.
    await graphql(participant, changes);
    const person = await prisma.people.findFirstOrThrow({
      where: { userId: participant.userId, deletedAt: null },
      select: { id: true },
    });
    personId = person.id;
  });

  afterEach(async () => {
    if (!eventIds.length && !majorIds.length) return;
    const eventId = { in: eventIds };
    const majorEventId = { in: majorIds };
    await prisma.$transaction([
      prisma.eventScheduleDeliveryOutbox.deleteMany({ where: { eventId } }),
      prisma.auditLogEntry.deleteMany({ where: { OR: [{ eventId }, { majorEventId }] } }),
      prisma.majorEventSubscriptionEventSelection.deleteMany({ where: { eventId } }),
      prisma.majorEventSubscription.deleteMany({ where: { majorEventId } }),
      prisma.eventSubscription.deleteMany({ where: { eventId } }),
      prisma.event.deleteMany({ where: { id: eventId } }),
      prisma.priceTier.deleteMany({ where: { price: { majorEventId } } }),
      prisma.majorEventPrice.deleteMany({ where: { majorEventId } }),
      prisma.majorEvent.deleteMany({ where: { id: majorEventId } }),
    ]);
    eventIds.length = 0;
    majorIds.length = 0;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma?.$disconnect();
  });

  async function activity(name: string, hours: number, options: Partial<Prisma.EventUncheckedCreateInput> = {}) {
    const startDate = new Date(Date.now() + hours * 3_600_000);
    const event = await prisma.event.create({
      data: {
        id: randomUUID(),
        name,
        startDate,
        endDate: new Date(+startDate + 3_600_000),
        publicationState: 'PUBLISHED',
        allowSubscription: true,
        slots: 1,
        ...options,
      },
    });
    eventIds.push(event.id);
    return event;
  }

  async function paidRegistration(ranked = false) {
    const major = await prisma.majorEvent.create({
      data: {
        name: 'Semana de tecnologia',
        startDate: new Date(Date.now() + 86_400_000),
        endDate: new Date(Date.now() + 7 * 86_400_000),
        publicationState: 'PUBLISHED',
        rankedSubscriptionEnabled: ranked,
        requiresImageLicenseAgreement: false,
        isPaymentRequired: true,
        majorEventPrices: {
          create: {
            type: 'TIERED',
            tiers: {
              create: [
                { name: 'Estudante', value: 3500 },
                { name: 'Comunidade', value: 5000 },
              ],
            },
          },
        },
      },
    });
    majorIds.push(major.id);
    return prisma.majorEventSubscription.create({
      data: {
        majorEventId: major.id,
        personId,
        subscriptionStatus: 'CONFIRMED',
        subscriptionFlow: ranked ? 'RANKED_VOTING' : 'REGULAR',
        paymentTier: 'Estudante',
        // The amount actually paid predates the current price.
        amountPaid: 2400,
        paymentDate: new Date(Date.now() - 86_400_000),
      },
    });
  }

  it('keeps a personal, revision-bound cancellation notice without a seat or selection, even after registration closes', async () => {
    const { majorEventId } = await paidRegistration();
    const event = await activity('Credenciamento', 48, { majorEventId, autoSubscribe: true });
    await prisma.majorEvent.update({
      where: { id: majorEventId },
      data: { subscriptionEndDate: new Date(Date.now() - 60_000) },
    });
    const plan = await graphql<{ revision: string }>(organizer, preview, { id: event.id });
    expect(plan).toMatchObject({ total: 1, moving: 0 });
    await graphql(organizer, cancel, { id: event.id, revision: plan.revision });
    const date = event.startDate.toISOString().slice(0, 10);
    const day = await graphqlData<CurrentUserMyDayQuery>(participant, CURRENT_USER_MY_DAY_QUERY, { date });
    expect(day.currentUserMyDay).toMatchObject({
      hasContent: true,
      changes: [{ kind: 'CANCELED', confirmed: false, reviewed: false, event: { id: event.id } }],
    });
    const revision = day.currentUserMyDay.changes?.[0]?.revision;
    if (!revision) throw new Error('Expected a reviewable cancellation in My Day.');
    const history = `query History($majorEventId: String!) {
      result: currentUserMajorEventSubscription(majorEventId: $majorEventId) {
        selectedEvents { id } canceledEvents { id name }
      }
    }`;
    expect(await graphql(participant, history, { majorEventId })).toEqual({
      selectedEvents: [],
      canceledEvents: [{ id: event.id, name: event.name }],
    });
    expect(await graphql(organizer, history, { majorEventId })).toBeNull();
    await expect(graphql(organizer, acknowledge, { id: event.id, revision })).rejects.toThrow('A programação mudou');
    await graphql(participant, acknowledge, { id: event.id, revision });
    expect(
      await prisma.eventCancellationParticipant.findUniqueOrThrow({
        where: { eventId_personId: { eventId: event.id, personId } },
      }),
    ).toMatchObject({ reviewedAt: expect.any(Date), reviewedRevision: revision });
    expect(await graphql(participant, changes)).toMatchObject([{ revision, reviewed: true }]);

    await prisma.event.update({ where: { id: event.id }, data: { name: 'Credenciamento da manhã' } });
    expect(await graphql(participant, changes)).toMatchObject([
      { revision: expect.not.stringMatching(revision), reviewed: false },
    ]);
    await expect(graphql(participant, acknowledge, { id: event.id, revision })).rejects.toThrow('A programação mudou');
  });

  it.each([false, true])(
    'preserves actual payment and independent seats in a confirmed major event (ranked=%s)',
    async (ranked) => {
      const registration = await paidRegistration(ranked);
      const { majorEventId, paymentTier } = registration;
      const options = { majorEventId, type: 'MINICURSO' as const };
      const source = await activity('Original', 32, options);
      const target = await activity('Outra turma', 36, options);
      const retained = await activity('Oficina mantida', 48, options);
      const separate = await activity('Inscrição da equipe', 72, { majorEventId, isPubliclyListed: false });
      await prisma.eventSubscription.createMany({
        data: [source, retained, separate].map((event) => ({ personId, eventId: event.id })),
      });
      await prisma.majorEventSubscriptionEventSelection.createMany({
        data: [source, retained].map((event) => ({ subscriptionId: registration.id, eventId: event.id })),
      });
      const plan = await graphql<{ revision: string }>(organizer, preview, { id: source.id });
      await graphql(organizer, cancel, { id: source.id, revision: plan.revision });
      const input = {
        majorEventId,
        paymentTier,
        selectedEventIds: [target.id, retained.id],
        fromEventId: source.id,
        ...(ranked && { desiredCourses: 2, desiredLectures: 0, desiredUncategorized: 0 }),
      };
      const review = `query Preview($input: UpsertCurrentUserMajorEventSubscriptionInput!) {
      result: reviewMajorSwitch(input: $input) { revision ranked leaving { id } joining { id } }
    }`;
      const apply = `mutation Swap($input: UpsertCurrentUserMajorEventSubscriptionInput!) {
      result: upsertCurrentUserMajorEventSubscription(input: $input) { id subscriptionStatus paymentTier amountPaid }
    }`;
      await expect(graphql(participant, review, { input: { ...input, paymentTier: 'Comunidade' } })).rejects.toThrow(
        'mesma faixa',
      );
      const offer = await graphql<{ revision: string }>(participant, review, { input });
      expect(offer).toMatchObject({ ranked, leaving: [{ id: source.id }], joining: [{ id: target.id }] });
      const command = { ...input, reviewRevision: offer.revision };
      if (ranked) await expect(graphql(participant, apply, { input: command })).rejects.toThrow('Confirme a troca');
      const activeSeats = async () => {
        const rows = await prisma.eventSubscription.findMany({
          where: { personId, eventId: { in: eventIds }, deletedAt: null },
          select: { eventId: true },
        });
        return rows.map((row) => row.eventId).sort();
      };
      expect(await activeSeats()).toEqual([source.id, retained.id, separate.id].sort());
      const result = await graphql(participant, apply, { input: { ...command, confirmRankedSwap: ranked } });
      expect(result).toEqual({ id: registration.id, subscriptionStatus: 'CONFIRMED', paymentTier, amountPaid: 2400 });
      expect(await activeSeats()).toEqual([target.id, retained.id, separate.id].sort());
      const persisted = await prisma.majorEventSubscription.findUniqueOrThrow({
        where: { id: registration.id },
        include: { selectedEvents: { where: { deletedAt: null } } },
      });
      expect(persisted).toMatchObject({ paymentDate: registration.paymentDate, canceledEventIds: [source.id] });
      expect(persisted.selectedEvents.map((row) => row.eventId).sort()).toEqual([target.id, retained.id].sort());
    },
  );

  it('authorizes both requests, rechecks capacity and transfers the reviewed seat exactly once', async () => {
    const source = await activity('Oficina original', 48);
    const target = await activity('Oficina substituta', 72);
    const seat = await prisma.eventSubscription.create({ data: { personId, eventId: source.id } });
    const ids = { id: source.id, target: target.id };

    await expect(graphql(participant, preview, ids)).rejects.toThrow('FORBIDDEN');
    const plan = await graphql<{ revision: string }>(organizer, preview, ids);
    expect(plan).toMatchObject({ total: 1, moving: 1, blocked: [] });
    await expect(graphql(participant, cancel, { ...ids, revision: plan.revision })).rejects.toThrow('FORBIDDEN');

    await prisma.event.update({ where: { id: target.id }, data: { slots: 0 } });
    await expect(graphql(organizer, cancel, { ...ids, revision: plan.revision })).rejects.toThrow('A lista mudou');
    expect(await prisma.event.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({
      canceledAt: null,
      deletedAt: null,
    });
    expect(await prisma.eventSubscription.findUniqueOrThrow({ where: { id: seat.id } })).toMatchObject({
      eventId: source.id,
      deletedAt: null,
    });
    expect(await prisma.auditLogEntry.count({ where: { eventId: source.id } })).toBe(0);
    expect(await prisma.eventScheduleDeliveryOutbox.count({ where: { eventId: source.id } })).toBe(0);

    await prisma.event.update({ where: { id: target.id }, data: { slots: 1 } });
    const { revision } = await graphql<{ revision: string }>(organizer, preview, ids);
    await expect(graphql(organizer, cancel, { ...ids, revision })).resolves.toEqual({ total: 1, moving: 1, revision });
    await expect(graphql(organizer, cancel, { ...ids, revision })).rejects.toThrow(`Event ${source.id} was not found`);
    expect(await prisma.eventSubscription.findUniqueOrThrow({ where: { id: seat.id } })).toMatchObject({
      eventId: target.id,
      personId,
      replacedEventId: source.id,
      replacedAt: expect.any(Date),
      deletedAt: null,
    });
    const archived = await prisma.event.findUniqueOrThrow({ where: { id: source.id } });
    expect(archived).toMatchObject({
      canceledAt: expect.any(Date),
      deletedAt: archived.canceledAt,
      replacementEventId: target.id,
    });
    expect(await prisma.event.findUniqueOrThrow({ where: { id: target.id } })).toMatchObject({ slotsAvailable: 0 });
    expect(await prisma.eventCancellationParticipant.findMany({ where: { eventId: source.id } })).toEqual([
      expect.objectContaining({ personId, reviewedAt: null }),
    ]);
    const audit = await prisma.auditLogEntry.findMany({
      where: { eventId: source.id, actorId: organizer.userId },
      select: { permission: true, entityId: true, operation: true },
    });
    expect(audit).toHaveLength(2);
    expect(audit).toEqual(
      expect.arrayContaining([
        { entityId: seat.id, permission: Permission.Subscription.Update, operation: 'UPDATE' },
        { entityId: source.id, permission: Permission.Event.Delete, operation: 'DELETE' },
      ]),
    );

    const notices = await graphql<Change[]>(participant, changes);
    expect(notices.filter((item) => eventIds.includes(item.event.id))).toEqual([
      expect.objectContaining({
        kind: 'REPLACED',
        event: { id: target.id, name: target.name },
        previousName: source.name,
        reviewed: false,
        confirmed: true,
      }),
    ]);
    const notice = notices.find((item) => item.event.id === target.id);
    if (!notice) throw new Error('Expected a notice for the transferred seat.');
    const read = { id: target.id, revision: notice.revision };
    await expect(graphql(organizer, acknowledge, read)).rejects.toThrow('A programação mudou');
    await expect(graphql(participant, acknowledge, { ...read, revision: 'stale' })).rejects.toThrow(
      'A programação mudou',
    );
    await expect(graphql(participant, acknowledge, read)).resolves.toBe(true);
    await expect(graphql(participant, acknowledge, read)).resolves.toBe(true);
    expect(await graphql<Change[]>(participant, changes)).toContainEqual(
      expect.objectContaining({
        revision: notice.revision,
        reviewed: true,
      }),
    );
    expect(
      await prisma.auditLogEntry.count({
        where: { actorId: participant.userId, entityId: seat.id, eventId: target.id, operation: 'UPDATE' },
      }),
    ).toBe(1);
  });

  it('compares the proposed time, detects a real overlap and preserves the original seat until a fresh review succeeds', async () => {
    const source = await activity('Oficina', 24);
    const other = await activity('Encontro', 48, { locationName: 'Sala 2' });
    const target = await activity('Alternativa', 72);
    const hidden = await activity('Convite privado', 96, { audience: 'INVITATION_ONLY' });
    await prisma.eventSubscription.createMany({
      data: [source, other].map(({ id }) => ({ personId, eventId: id })),
    });
    const input = { startDate: other.startDate, endDate: other.endDate, locationName: 'Sala 2' };
    const impact = await graphql<{ scenarios: { conflicts: number }[] }>(
      organizer,
      `
        query Impact($id: String!, $input: EventUpdateInput!) {
          result: previewEventImpact(id: $id, input: $input) {
            participants
            scenarios {
              conflicts
              newConflicts
              rooms
            }
          }
        }
      `,
      { id: source.id, input },
    );
    expect(impact).toMatchObject({ participants: 1 });
    expect(impact.scenarios[0]).toEqual({ conflicts: 1, newConflicts: 1, rooms: [other.name] });
    expect(await graphql(participant, changes)).toEqual([]);
    await graphql(
      organizer,
      `
        mutation Move($id: String!, $input: EventUpdateInput!) {
          result: updateEvent(id: $id, input: $input) {
            id
          }
        }
      `,
      { id: source.id, input: { ...input, publishAfterUpdate: true } },
    );
    expect(await graphql(participant, changes)).toEqual([
      expect.objectContaining({
        kind: 'MOVED',
        event: { id: source.id, name: source.name },
        previousStart: source.startDate.toISOString(),
        conflicts: [{ id: other.id }],
      }),
    ]);
    const choices = await graphql<{ events: { id: string }[] }[]>(
      participant,
      'query Options($id: String!) { result: scheduleAlternatives(eventId: $id) { events { id } } }',
      { id: source.id },
    );
    const options = choices.flatMap((group) => group.events.map((item) => item.id));
    expect(options).toContain(target.id);
    expect(options).not.toContain(hidden.id);
    expect(options).not.toContain(other.id);
    const review = (to: string) =>
      graphql<{ revision: string }>(
        participant,
        `
          query Review($from: String!, $to: String!) {
            result: reviewStandaloneSwitch(fromEventId: $from, eventId: $to) {
              leaving {
                id
              }
              joining {
                id
              }
              revision
            }
          }
        `,
        { from: source.id, to },
      );
    await expect(review(hidden.id)).rejects.toThrow('não está mais disponível');
    const first = await review(target.id);
    expect(first).toMatchObject({ leaving: [{ id: source.id }], joining: [{ id: target.id }] });
    const swap = (revision: string) =>
      graphql(
        participant,
        `
          mutation Switch($from: String!, $to: String!, $revision: String!) {
            result: subscribeCurrentUserStandaloneEvent(eventId: $to, fromEventId: $from, reviewRevision: $revision) {
              id
            }
          }
        `,
        { from: source.id, to: target.id, revision },
      );
    const activeSeats = async () => {
      const rows = await prisma.eventSubscription.findMany({
        where: { personId, eventId: { in: eventIds }, deletedAt: null },
        select: { eventId: true },
      });
      return rows.map((row) => row.eventId).sort();
    };
    await prisma.event.update({ where: { id: target.id }, data: { locationName: 'Sala 3' } });
    await expect(swap(first.revision)).rejects.toThrow('Revise a troca novamente');
    expect(await activeSeats()).toEqual([source.id, other.id].sort());
    const fresh = await review(target.id);
    await expect(swap(fresh.revision)).resolves.toEqual({ id: target.id });
    expect(await activeSeats()).toEqual([target.id, other.id].sort());
    expect(await graphql(participant, changes)).toEqual([]);
    await expect(swap(fresh.revision)).rejects.toThrow('Esta troca não está disponível');
    expect(await activeSeats()).toEqual([target.id, other.id].sort());
  });
});
