import { EventGroupUpdateInput, EventUpdateInput } from '@cacic-fct/shared-data-types';
import { Permission } from '@cacic-fct/shared-permissions';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Args, Context, Query, Resolver } from '@nestjs/graphql';
import type { Prisma } from '@prisma/client';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import {
  AuthorizationPolicyService,
  type AccessibleEventGrantTargets,
} from '../authorization/authorization-policy.service';
import type { GraphqlContext } from '../current-user/selects';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEventCertificateSettings } from './event-certificate-settings';
import { impactSelect, ruleChanges, scenarios, ScheduleImpact } from './schedule-impact';

function visible(targets: AccessibleEventGrantTargets | null): Prisma.EventWhereInput {
  if (!targets) return {};
  const majors = [...targets.majorEventIds];
  return {
    OR: [
      { id: { in: [...targets.eventIds] } },
      { eventGroupId: { in: [...targets.eventGroupIds] } },
      { majorEventId: { in: majors } },
      { eventGroup: { majorEventId: { in: majors }, deletedAt: null } },
    ],
  };
}

@Resolver()
export class ScheduleImpactResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: AuthorizationPolicyService,
  ) {}

  @Query(() => ScheduleImpact)
  @RequirePermissions(Permission.Event.Update)
  previewEventImpact(
    @Args('id', { type: () => String }) id: string,
    @Args('input', { type: () => EventUpdateInput }) input: EventUpdateInput,
    @Context() context: GraphqlContext,
  ) {
    return this.preview(context, id, input, false);
  }

  @Query(() => ScheduleImpact)
  @RequirePermissions(Permission.EventGroup.Update)
  previewGroupImpact(
    @Args('id', { type: () => String }) id: string,
    @Args('input', { type: () => EventGroupUpdateInput }) input: EventGroupUpdateInput,
    @Context() context: GraphqlContext,
  ) {
    return this.preview(context, id, input, true);
  }

  private async preview(
    context: GraphqlContext,
    id: string,
    input: EventUpdateInput | EventGroupUpdateInput,
    group: boolean,
  ): Promise<ScheduleImpact> {
    const user = context.req?.user ?? context.request?.user;
    await this.policy.assertPermissions(
      user,
      [group ? Permission.EventGroup.Update : Permission.Event.Update, Permission.Subscription.Read],
      group ? { eventGroupId: id } : { eventId: id },
    );
    const scopes = await Promise.all(
      [Permission.Event.Read, Permission.Subscription.Read, Permission.EventLecturer.Read].map((permission) =>
        this.policy.accessibleEventTargets(user, permission),
      ),
    );
    const [read, registrations, lecturers] = scopes;
    const where: Prisma.EventWhereInput = {
      deletedAt: null,
      AND: [
        visible(read),
        visible(registrations),
        { OR: [{ eventGroupId: null }, { eventGroup: { deletedAt: null } }] },
        { OR: [{ majorEventId: null }, { majorEvent: { deletedAt: null } }] },
      ],
    };
    const target = group ? { eventGroupId: id } : { id };
    const saved = await this.prisma.event.findMany({
      where: { ...where, ...target },
      select: impactSelect,
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
    const original = group
      ? await this.prisma.eventGroup.findFirst({ where: { id, deletedAt: null } })
      : await this.prisma.event.findFirst({ where: { ...where, id }, include: { eventGroup: true } });
    if (!original || (!group && !saved.length)) throw new NotFoundException('Programação indisponível.');
    const edit = group ? new EventUpdateInput() : (input as EventUpdateInput);
    if ('eventGroup' in original && edit.eventGroupId && edit.eventGroupId !== original.eventGroupId) {
      await this.policy.assertPermissions(user, [Permission.Event.Update], { eventGroupId: edit.eventGroupId });
    }
    const proposed = saved.map((event) => ({
      ...event,
      startDate: edit.startDate ?? event.startDate,
      endDate: edit.endDate ?? event.endDate,
      locationName: edit.locationName === undefined ? event.locationName : edit.locationName,
      isVirtual: edit.isVirtual ?? event.isVirtual,
      eventGroupId: edit.eventGroupId === undefined ? event.eventGroupId : edit.eventGroupId,
    }));
    if (proposed.some((event) => event.endDate < event.startDate)) {
      throw new BadRequestException('Confira os horários de início e fim.');
    }
    const periods = [...saved, ...proposed].map((event) => ({
      startDate: { lt: new Date(+event.endDate + 3600000) },
      endDate: { gt: new Date(+event.startDate - 3600000) },
    }));
    const others = periods.length
      ? await this.prisma.event.findMany({
          where: { ...where, NOT: target, OR: periods, publicationState: { in: ['PUBLISHED', 'SCHEDULED'] } },
          select: impactSelect,
          orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
        })
      : [];
    if (lecturers) {
      const allowed = await this.prisma.event.findMany({
        where: { AND: [visible(lecturers)], id: { in: [...saved, ...others].map((event) => event.id) } },
        select: { id: true },
      });
      const ids = new Set(allowed.map((event) => event.id));
      for (const event of [...saved, ...proposed, ...others]) {
        if (!ids.has(event.id)) event.lecturers = [];
      }
    }
    const participants = new Set(saved.flatMap((event) => event.subscriptions.map((item) => item.personId)));
    const pending = new Set(
      saved.flatMap((event) => event.majorEventSelections.map((item) => item.subscription.personId)),
    );
    const certificateGroup =
      !('eventGroup' in original) || edit.eventGroupId === null
        ? null
        : edit.eventGroupId === undefined || edit.eventGroupId === original.eventGroupId
          ? original.eventGroup
          : ((await this.prisma.eventGroup.findFirst({
              where: { id: edit.eventGroupId, deletedAt: null },
              select: {
                shouldIssueCertificate: true,
                shouldIssueCertificateForNonPayingAttendees: true,
                shouldIssueCertificateForNonSubscribedAttendees: true,
              },
            })) ?? { shouldIssueCertificate: false });
    const warnings = ruleChanges(
      original,
      'eventGroup' in original ? normalizeEventCertificateSettings(edit, certificateGroup) : input,
    );
    if (edit.slots != null && edit.slots < participants.size) {
      warnings.push('Inscrições acima do novo limite de vagas: ' + (participants.size - edit.slots) + '.');
    }
    if (
      'eventGroup' in original &&
      original.eventGroup?.shouldIssueCertificate &&
      ((edit.startDate && +edit.startDate !== +original.startDate) ||
        (edit.endDate && +edit.endDate !== +original.endDate))
    ) {
      warnings.push(
        original.eventGroup.shouldIssuePartialCertificate
          ? 'O grupo permite certificado parcial. Confira a carga horária.'
          : 'O certificado do grupo exige presença em todas as atividades. Confira os novos conflitos.',
      );
    }
    if (input.shouldIssueCertificate === false && original.shouldIssueCertificate) {
      warnings.push('A emissão será desativada. Confira os certificados já emitidos e os pedidos pendentes.');
    }
    if (input.shouldIssueCertificate && (edit.shouldCollectAttendance === false || warnings.length)) {
      warnings.push(
        'Confira a coleta de presença e a carga horária antes da emissão. A simulação não emite nem revoga certificados.',
      );
    }
    return {
      participants: participants.size,
      pending: [...pending].filter((id) => !participants.has(id)).length,
      sessions: saved.length,
      scenarios: scenarios(saved, proposed, others),
      warnings,
      scoped: scopes.some(Boolean),
    };
  }
}
