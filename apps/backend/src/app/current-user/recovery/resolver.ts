import { Permission } from '@cacic-fct/shared-permissions';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { runSerializablePrismaTransaction } from '../../common/serializable-prisma-transaction';
import { ConflictException, UseGuards } from '@nestjs/common';
import { Args, Context, Mutation, Query, Resolver } from '@nestjs/graphql';
import { PrismaService } from '../../prisma/prisma.service';
import { RateLimit } from '../../rate-limit/rate-limit.decorator';
import { RateLimitGuard } from '../../rate-limit/rate-limit.guard';
import { RATE_LIMIT_POLICIES } from '../../rate-limit/rate-limit.policies';
import { CurrentUserContextService } from '../context.service';
import type { GraphqlContext } from '../selects';
import { alternatives, standaloneReview } from './alternatives';
import { requireChange, scheduleChanges, session } from './changes';
import { ScheduleAlternative, ScheduleChange, ScheduleSwitchReview } from './models';

@Resolver()
@UseGuards(RateLimitGuard)
export class ScheduleRecoveryResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: CurrentUserContextService,
    private readonly audit: AuditLogService,
  ) {}

  @Query(() => [ScheduleChange])
  @RateLimit(RATE_LIMIT_POLICIES.scheduleChanges)
  async currentUserScheduleChanges(@Context() context: GraphqlContext) {
    const actor = this.users.getAuthenticatedUser(context);
    const { person } = await this.users.resolveCurrentUserContext(actor, false, { requestContext: context });
    return person ? scheduleChanges(this.prisma, person.id, new Date(), actor.sub) : [];
  }

  @Mutation(() => Boolean)
  @RateLimit(RATE_LIMIT_POLICIES.scheduleChanges)
  async acknowledgeScheduleChange(
    @Context() context: GraphqlContext,
    @Args('eventId', { type: () => String }) eventId: string,
    @Args('revision', { type: () => String }) revision: string,
  ) {
    const actor = this.users.getAuthenticatedUser(context);
    const { id: personId } = await this.users.requireCurrentPerson(context);
    return runSerializablePrismaTransaction(this.prisma, async (tx) => {
      // Serialize the review baseline with edits that update the event and its schedule audit.
      await tx.$executeRaw`SELECT "id" FROM "events" WHERE "id" = ${eventId} FOR UPDATE`;
      const now = new Date();
      const changes = await scheduleChanges(tx, personId, now, actor.sub);
      const change = changes.find((item) => item.event.id === eventId && item.revision === revision);
      if (!change) throw new ConflictException('A programação mudou. Atualize e confira novamente.');
      if (change.reviewed) return true;
      if (change.cancellationSnapshot) {
        await tx.eventCancellationParticipant.update({
          where: { eventId_personId: { eventId, personId } },
          data: { reviewedAt: now, reviewedRevision: revision },
        });
        await this.audit.record(
          {
            actor,
            entityId: eventId,
            entityType: 'EVENT',
            operation: 'UPDATE',
            scope: { eventId, majorEventId: change.majorEventId },
            before: { scheduleReviewed: false },
            after: { scheduleReviewed: true },
            squashWindowMs: 0,
            summary: 'Participante conferiu o cancelamento na programação.',
          },
          tx,
        );
        return true;
      }
      const data = { reviewedScheduleRevision: revision, reviewedScheduleAt: now };
      const enrollment = change.confirmed
        ? await tx.eventSubscription.findFirstOrThrow({
            where: { personId, eventId, deletedAt: null },
            select: { id: true },
          })
        : await tx.majorEventSubscription.findFirstOrThrow({
            where: { personId, majorEventId: change.majorEventId ?? '', deletedAt: null },
            select: { id: true },
          });
      if (change.confirmed) {
        await tx.eventSubscription.update({ where: { id: enrollment.id }, data });
      } else {
        await tx.majorEventSubscriptionEventSelection.updateMany({
          where: { subscriptionId: enrollment.id, eventId, deletedAt: null },
          data,
        });
      }
      await this.audit.record(
        {
          actor,
          entityId: enrollment.id,
          entityType: change.confirmed ? 'EVENT_SUBSCRIPTION' : 'MAJOR_EVENT_SUBSCRIPTION',
          operation: 'UPDATE',
          scope: { permission: Permission.Subscription.Update, eventId, majorEventId: change.majorEventId },
          before: { scheduleReviewed: false },
          after: { scheduleReviewed: true },
          squashWindowMs: 0,
          summary: 'Participante conferiu a mudança na programação.',
        },
        tx,
      );
      return true;
    });
  }

  @Query(() => [ScheduleAlternative])
  @RateLimit(RATE_LIMIT_POLICIES.currentUserMyDay)
  async scheduleAlternatives(
    @Context() context: GraphqlContext,
    @Args('eventId', { type: () => String }) eventId: string,
    @Args('majorEventId', { type: () => String, nullable: true }) majorEventId?: string,
  ): Promise<ScheduleAlternative[]> {
    const person = await this.users.requireCurrentPerson(context);
    const now = new Date();
    const change = await requireChange(this.prisma, person.id, eventId, majorEventId ?? null, now);
    const groups = await alternatives(this.prisma, person.id, change, now);
    return groups.map((group) => ({ name: group[0].eventGroup?.name ?? group[0].name, events: group.map(session) }));
  }

  @Query(() => ScheduleSwitchReview)
  @RateLimit(RATE_LIMIT_POLICIES.currentUserMyDay)
  async reviewStandaloneSwitch(
    @Context() context: GraphqlContext,
    @Args('fromEventId', { type: () => String }) fromEventId: string,
    @Args('eventId', { type: () => String }) eventId: string,
  ): Promise<ScheduleSwitchReview> {
    const person = await this.users.requireCurrentPerson(context);
    const now = new Date();
    const change = await requireChange(this.prisma, person.id, fromEventId, null, now);
    return standaloneReview(this.prisma, person.id, change, eventId, now);
  }
}
