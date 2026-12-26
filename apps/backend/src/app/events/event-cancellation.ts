import { availableEventFormLinkWhere } from '../event-forms/event-form-response-submission';
import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { Field, Int, ObjectType } from '@nestjs/graphql';
import type { Prisma } from '@prisma/client';
import { activeParents, sessionSelect } from '../current-user/recovery/changes';
import { MAJOR_EVENT_BASE_SELECT } from '../current-user/selects';
import {
  ensureTierAllowsEventIds,
  getTierAutomaticEventIds,
  resolvePriceTierEventPolicy,
} from '../current-user/major-events/tier-event-policy';
import { PUBLIC_REGULAR_EVENT_WHERE } from '../public-events/models';
import { ACTIVE_MAJOR_EVENT_REGISTRATION_STATUSES } from './attendance-eligibility';

@ObjectType()
export class CancellationBlock {
  @Field(() => String)
  reason!: string;

  @Field(() => Int)
  count!: number;
}

@ObjectType()
export class CancellationPreview {
  @Field(() => String)
  revision!: string;

  @Field(() => Int)
  total!: number;

  @Field(() => Int)
  moving!: number;

  @Field(() => [CancellationBlock])
  blocked!: CancellationBlock[];

  @Field(() => String)
  name!: string;

  @Field(() => String, { nullable: true })
  replacementName?: string;

  @Field(() => Date, { nullable: true })
  replacementStart?: Date;
}

const activity = {
  ...sessionSelect,
  audience: true,
  requiresImageLicenseAgreement: true,
  eventGroup: { select: { majorEventId: true, requiresImageLicenseAgreement: true } },
} satisfies Prisma.EventSelect;

const attendee = {
  id: true,
  personId: true,
  createdAt: true,
  imageLicenseAgreementAccepted: true,
  eventGroupSubscription: { select: { imageLicenseAgreementAccepted: true } },
} satisfies Prisma.EventSubscriptionSelect;

type Move = {
  personId: string;
  seatId?: string;
  selectionId?: string;
  subscriptionId?: string;
  createdAt: Date;
  consent: boolean;
  tier?: string | null;
  status?: string;
  ranked?: boolean;
};

export function allocateReplacements(
  registrations: Move[],
  capacity: number,
  blockedReason: (row: Move) => string | null,
) {
  const moving: Move[] = [];
  const blocked = new Map<string, number>();
  let seats = capacity;
  const ordered = [...registrations].sort(
    (a, b) => +a.createdAt - +b.createdAt || a.personId.localeCompare(b.personId),
  );
  for (const row of ordered) {
    const reason = blockedReason(row) ?? (row.seatId && seats <= 0 ? 'Sem vagas' : null);
    if (reason) {
      blocked.set(reason, (blocked.get(reason) ?? 0) + 1);
    } else {
      moving.push(row);
      if (row.seatId) seats--;
    }
  }
  return { moving, blocked: [...blocked].map(([reason, count]) => ({ reason, count })) };
}

export async function cancellationPlan(
  tx: Prisma.TransactionClient,
  id: string,
  replacementId?: string | null,
  forceSlots = false,
) {
  const now = new Date();
  const source = await tx.event.findFirst({
    where: { id, deletedAt: null, sportsMatch: { is: null } },
    select: {
      ...activity,
      autoSubscribe: true,
      publicationState: true,
      subscriptions: { where: { deletedAt: null, person: { deletedAt: null } }, select: attendee },
      majorEventSelections: {
        where: { deletedAt: null, subscription: { deletedAt: null, subscriptionStatus: { not: 'CANCELED' } } },
        select: {
          id: true,
          createdAt: true,
          subscription: {
            select: {
              id: true,
              majorEventId: true,
              personId: true,
              paymentTier: true,
              subscriptionStatus: true,
              subscriptionFlow: true,
              imageLicenseAgreementAccepted: true,
            },
          },
        },
      },
      attendances: { select: { personId: true }, take: 1 },
    },
  });
  if (!source || source.startDate <= now || source.attendances.length) {
    throw new BadRequestException('Escolha uma atividade futura, sem presenças registradas.');
  }
  const majorId = source.majorEventId ?? source.eventGroup?.majorEventId;
  const registrations = new Map<string, Move>();
  for (const seat of source.subscriptions) {
    registrations.set(seat.personId, {
      personId: seat.personId,
      seatId: seat.id,
      createdAt: seat.createdAt,
      consent: seat.eventGroupSubscription?.imageLicenseAgreementAccepted ?? seat.imageLicenseAgreementAccepted,
    });
  }
  for (const selection of source.majorEventSelections) {
    const sub = selection.subscription;
    const seat = registrations.get(sub.personId);
    registrations.set(sub.personId, {
      ...seat,
      personId: sub.personId,
      createdAt: seat?.createdAt ?? selection.createdAt,
      selectionId: selection.id,
      subscriptionId: sub.id,
      tier: sub.paymentTier,
      status: sub.majorEventId === majorId ? sub.subscriptionStatus : 'INVALID',
      consent: sub.imageLicenseAgreementAccepted,
      ranked: sub.subscriptionFlow === 'RANKED_VOTING',
    });
  }
  const destination = replacementId
    ? await tx.event.findFirst({
        where: { id: replacementId, AND: [PUBLIC_REGULAR_EVENT_WHERE, activeParents] },
        select: {
          ...activity,
          slots: true,
          allowSubscription: true,
          subscriptionStartDate: true,
          subscriptionEndDate: true,
          audienceInvitations: { select: { personId: true } },
          subscriptions: { where: { deletedAt: null }, select: { personId: true } },
          majorEventSelections: {
            where: { deletedAt: null, subscription: { deletedAt: null } },
            select: { subscription: { select: { personId: true } } },
          },
          formLinks: {
            where: {
              deletedAt: null,
              requiredInSubscriptionFlow: true,
              insertInSubscriptionFlow: true,
              form: { deletedAt: null, publicationState: 'PUBLISHED' },
              ...availableEventFormLinkWhere(now),
            },
            take: 1,
            select: { id: true },
          },
        },
      })
    : null;
  if (
    replacementId &&
    (!destination ||
      destination.id === id ||
      destination.startDate <= now ||
      source.eventGroupId !== destination.eventGroupId ||
      (majorId ?? null) !== (destination.majorEventId ?? destination.eventGroup?.majorEventId ?? null) ||
      (majorId && source.type !== destination.type))
  ) {
    throw new BadRequestException(
      'Escolha outro evento publicado e futuro do mesmo grupo e grande evento. Em grandes eventos, mantenha o tipo de atividade.',
    );
  }
  const majorEvents: Prisma.EventWhereInput = {
    OR: [{ majorEventId: majorId }, { eventGroup: { majorEventId: majorId, deletedAt: null } }],
  };
  // Cancellation concerns existing participants even after registration closes.
  const availableEvents =
    majorId && source.eventGroupId
      ? await tx.event.findMany({
          where: {
            eventGroupId: source.eventGroupId,
            AND: [activeParents, PUBLIC_REGULAR_EVENT_WHERE, majorEvents],
          },
          select: { id: true, eventGroupId: true, autoSubscribe: true },
        })
      : [source];
  const hasAutomaticEvents = availableEvents.some((event) => event.autoSubscribe);
  const major =
    majorId && (destination || source.autoSubscribe || hasAutomaticEvents)
      ? await tx.majorEvent.findFirstOrThrow({
          where: { id: majorId, deletedAt: null, ...(destination ? { publicationState: 'PUBLISHED' } : {}) },
          select: MAJOR_EVENT_BASE_SELECT,
        })
      : null;
  const policyEvents = major
    ? await tx.event.findMany({
        where: { deletedAt: null, AND: [majorEvents] },
        select: { id: true, eventGroupId: true },
      })
    : [];
  const automaticParticipantIds = new Set<string>();
  if (majorId && major && hasAutomaticEvents) {
    const participants = await tx.majorEventSubscription.findMany({
      where: {
        majorEventId: majorId,
        deletedAt: null,
        person: { deletedAt: null },
        personId: { notIn: [...registrations.keys()] },
        subscriptionStatus: { in: [...ACTIVE_MAJOR_EVENT_REGISTRATION_STATUSES] },
      },
      select: { personId: true, paymentTier: true },
      orderBy: { personId: 'asc' },
    });
    const eligibleTiers = new Map<string | null, boolean>();
    for (const { personId, paymentTier } of participants) {
      if (!eligibleTiers.has(paymentTier)) {
        let allowed = false;
        try {
          allowed = getTierAutomaticEventIds(
            resolvePriceTierEventPolicy(major, paymentTier),
            availableEvents,
            policyEvents,
          ).includes(id);
        } catch (error) {
          if (!(error instanceof BadRequestException)) throw error;
        }
        eligibleTiers.set(paymentTier, allowed);
      }
      if (eligibleTiers.get(paymentTier)) automaticParticipantIds.add(personId);
    }
  }
  const automaticParticipants = [...automaticParticipantIds];
  const conflicts = new Set<string>();
  if (destination) {
    const people = [...registrations.keys()];
    const overlapping = await tx.event.findMany({
      where: {
        id: { notIn: [id, destination.id] },
        deletedAt: null,
        publicationState: 'PUBLISHED',
        startDate: { lt: destination.endDate },
        endDate: { gt: destination.startDate },
      },
      select: {
        subscriptions: { where: { deletedAt: null, personId: { in: people } }, select: { personId: true } },
        lecturers: { where: { personId: { in: people } }, select: { personId: true } },
        attendanceCollectors: { where: { personId: { in: people } }, select: { personId: true } },
      },
    });
    for (const event of overlapping) {
      for (const row of [...event.subscriptions, ...event.lecturers, ...event.attendanceCollectors])
        conflicts.add(row.personId);
    }
  }
  const existing = new Set([
    ...(destination?.subscriptions.map((seat) => seat.personId) ?? []),
    ...(destination?.majorEventSelections.map(({ subscription }) => subscription.personId) ?? []),
  ]);
  const invited = new Set(destination?.audienceInvitations.map((item) => item.personId));
  const closed = (event: { subscriptionStartDate: Date | null; subscriptionEndDate: Date | null }) =>
    (event.subscriptionStartDate && now < event.subscriptionStartDate) ||
    (event.subscriptionEndDate && now > event.subscriptionEndDate);
  const capacity = destination?.slots == null ? Infinity : destination.slots - destination.subscriptions.length;
  const { moving, blocked } = allocateReplacements(
    [...registrations.values()],
    forceSlots ? Infinity : capacity,
    (row) => {
      if (!destination) return 'Sem substituto';
      if (existing.has(row.personId)) return 'Já tem inscrição ou seleção no substituto';
      if (row.ranked && row.seatId) return 'A vaga por preferência exige confirmação';
      if (row.status === 'INVALID' || (major && !row.selectionId)) return 'Inscrição incompatível';
      if (row.status && !['CONFIRMED', 'WAITING_RECEIPT_UPLOAD', 'RECEIPT_UNDER_REVIEW'].includes(row.status)) {
        return 'Inscrição em análise pela organização';
      }
      if (!destination.allowSubscription || closed(destination) || (major && closed(major)))
        return 'Inscrições fechadas';
      if (destination.audience === 'INVITATION_ONLY' && !invited.has(row.personId)) return 'Sem convite';
      if (destination.audience !== 'PUBLIC' && destination.audience !== 'INVITATION_ONLY')
        return 'Requer verificação de público';
      if (conflicts.has(row.personId)) return 'Conflito de horário';
      if (destination.formLinks.length) return 'Formulário obrigatório';
      const requiresConsent =
        major?.requiresImageLicenseAgreement ??
        destination.eventGroup?.requiresImageLicenseAgreement ??
        destination.requiresImageLicenseAgreement;
      if (requiresConsent && !row.consent) return 'Aceite de imagem pendente';
      if (major) {
        try {
          ensureTierAllowsEventIds(resolvePriceTierEventPolicy(major, row.tier), [destination.id], policyEvents);
        } catch (error) {
          if (error instanceof BadRequestException) return 'Faixa de pagamento incompatível';
          throw error;
        }
      }
      return null;
    },
  );
  if (automaticParticipants.length) {
    const reason = destination ? 'Inscrição automática sem vaga registrada' : 'Sem substituto';
    const existingBlock = blocked.find((block) => block.reason === reason);
    if (existingBlock) {
      existingBlock.count += automaticParticipants.length;
    } else {
      blocked.push({ reason, count: automaticParticipants.length });
    }
  }
  const revision = createHash('sha256')
    .update(
      JSON.stringify([
        id,
        source.updatedAt,
        destination?.id,
        destination?.updatedAt,
        major?.updatedAt,
        forceSlots,
        capacity,
        registrations.size,
        automaticParticipants,
        moving,
        blocked,
      ]),
    )
    .digest('hex');
  const preview: CancellationPreview = {
    revision,
    name: source.name,
    replacementName: destination?.name,
    replacementStart: destination?.startDate,
    total: registrations.size + automaticParticipants.length,
    moving: moving.length,
    blocked,
  };
  const participantIds = [...registrations.keys(), ...automaticParticipants];
  return { preview, moving, source, destination, majorId, participantIds };
}
