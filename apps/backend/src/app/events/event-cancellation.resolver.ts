import { recordScheduleNotification } from './event-subscriber-information';
import { Permission } from '@cacic-fct/shared-permissions';
import { ConflictException, Logger } from '@nestjs/common';
import { Args, Context, Mutation, Query, Resolver } from '@nestjs/graphql';
import type { Prisma } from '@prisma/client';
import { AuditLogService } from '../audit-log/audit-log.service';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator';
import { AuthorizationPolicyService } from '../authorization/authorization-policy.service';
import { FrozenResourceService } from '../common/frozen-resource.service';
import { runSerializablePrismaTransaction } from '../common/serializable-prisma-transaction';
import type { GraphqlContext } from '../current-user/selects';
import { EventFormsService } from '../event-forms/event-forms.service';
import { PrismaService } from '../prisma/prisma.service';
import { SportsBackingResourceLifecycleService } from '../sports/sports-backing-resource-lifecycle.service';
import { AttendanceCategoryService } from './attendance-category.service';
import { cancellationPlan, CancellationPreview } from './event-cancellation';
import { syncEventGroupMajorEvent } from './event-group-major-event';
import { EventPostCommitEffectsService } from './event-post-commit-effects.service';
import { EventSubscriptionCountersService } from './subscription-counters.service';
import { TicketSubscriptionSyncService } from './ticket-subscription-sync.service';

@Resolver()
export class EventCancellationResolver {
  private readonly logger = new Logger(EventCancellationResolver.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: AuthorizationPolicyService,
    private readonly frozen: FrozenResourceService,
    private readonly sports: SportsBackingResourceLifecycleService,
    private readonly audit: AuditLogService,
    private readonly counters: EventSubscriptionCountersService,
    private readonly attendance: AttendanceCategoryService,
    private readonly tickets: TicketSubscriptionSyncService,
    private readonly forms: EventFormsService,
    private readonly effects: EventPostCommitEffectsService,
  ) {}

  @Query(() => CancellationPreview)
  @RequirePermissions(Permission.Event.Delete)
  async previewEventCancellation(
    @Context() context: GraphqlContext,
    @Args('id', { type: () => String }) id: string,
    @Args('replacementId', { type: () => String, nullable: true }) replacementId?: string,
    @Args('forceSlots', { type: () => Boolean, nullable: true }) forceSlots = false,
  ) {
    const plan = await this.prepare(this.prisma, context, id, replacementId, forceSlots);
    return plan.preview;
  }

  private async prepare(
    tx: Prisma.TransactionClient,
    context: GraphqlContext,
    id: string,
    replacementId?: string,
    forceSlots = false,
  ) {
    const actor = context.req?.user ?? context.request?.user;
    await this.policy.assertPermissions(
      actor,
      [
        Permission.Event.Delete,
        Permission.Subscription.Read,
        ...(replacementId ? [Permission.Subscription.Update] : []),
      ],
      { eventId: id },
    );
    const frozen = this.frozen.forTransaction(tx);
    await frozen.assertEventMutable(id, actor, 'delete');
    await this.sports.assertEventDeleteAllowed(tx, id);
    if (replacementId) {
      await this.policy.assertPermissions(
        actor,
        [
          Permission.Event.Read,
          Permission.Subscription.Read,
          Permission.Subscription.Create,
          Permission.Subscription.Update,
        ],
        { eventId: replacementId },
      );
      await frozen.assertEventMutable(replacementId, actor, 'edit');
    }
    return cancellationPlan(tx, id, replacementId, forceSlots);
  }

  @Mutation(() => CancellationPreview)
  @RequirePermissions(Permission.Event.Delete)
  async cancelEvent(
    @Context() context: GraphqlContext,
    @Args('id', { type: () => String }) id: string,
    @Args('revision', { type: () => String }) revision: string,
    @Args('replacementId', { type: () => String, nullable: true }) replacementId?: string,
    @Args('forceSlots', { type: () => Boolean, nullable: true }) forceSlots = false,
  ): Promise<CancellationPreview> {
    const actor = context.req?.user ?? context.request?.user;
    const result = await runSerializablePrismaTransaction(
      this.prisma,
      async (tx) => {
        const { preview, moving, source, destination, majorId, participantIds } = await this.prepare(
          tx,
          context,
          id,
          replacementId,
          forceSlots,
        );
        if (preview.revision !== revision)
          throw new ConflictException('A lista mudou. Simule o cancelamento novamente.');
        const now = new Date();
        const formIds = new Set<string>();
        const ids = destination ? [id, destination.id] : [id];
        if (majorId && participantIds.length) {
          await tx.majorEventSubscription.updateMany({
            where: {
              majorEventId: majorId,
              personId: { in: participantIds },
              deletedAt: null,
              subscriptionStatus: { not: 'CANCELED' },
            },
            data: { canceledEventIds: { push: id } },
          });
        }
        if (destination && moving.length) {
          const data = {
            eventId: destination.id,
            replacedEventId: id,
            replacedAt: now,
            reviewedScheduleRevision: null,
            reviewedScheduleAt: null,
          };
          const seats = moving.flatMap((item) => (item.seatId ? [item.seatId] : []));
          const selections = moving.flatMap((item) => (item.selectionId ? [item.selectionId] : []));
          const moved = await tx.eventSubscription.updateMany({
            where: { eventId: id, id: { in: seats }, deletedAt: null },
            data,
          });
          const selected = await tx.majorEventSubscriptionEventSelection.updateMany({
            where: { eventId: id, id: { in: selections }, deletedAt: null },
            data,
          });
          if (moved.count !== seats.length || selected.count !== selections.length) {
            throw new ConflictException('As inscrições mudaram. Revise o cancelamento.');
          }
          for (const row of moving) {
            const entityId = row.seatId ?? row.subscriptionId;
            if (!entityId) throw new ConflictException('Inscrição indisponível.');
            const archived = await this.forms.archiveResponsesForSubscriptionScope(
              tx,
              row.personId,
              { majorEventId: null, selectedEventIds: new Set([id]) },
              now,
            );
            archived.forEach((formId) => formIds.add(formId));
            if (row.seatId) await this.tickets.forEvents(tx, ids, row.personId);
            await this.audit.record(
              {
                actor,
                entityId,
                entityType: row.seatId ? 'EVENT_SUBSCRIPTION' : 'MAJOR_EVENT_SUBSCRIPTION',
                operation: 'UPDATE',
                squashWindowMs: 0,
                before: { eventId: id, personId: row.personId },
                after: { eventId: destination.id, personId: row.personId },
                scope: { permission: Permission.Subscription.Update, eventId: id, majorEventId: majorId },
                summary: 'Inscrição transferida para a atividade substituta.',
              },
              tx,
            );
          }
          await this.attendance.refreshForEventPersons(
            ids,
            moving.map((row) => row.personId),
            tx,
          );
          await this.counters.refresh(tx, ids);
        }
        const cancellation = { deletedAt: now, canceledAt: now, replacementEventId: destination?.id ?? null };
        await tx.event.update({ where: { id, deletedAt: null }, data: cancellation });
        await syncEventGroupMajorEvent(tx, [source.eventGroupId]);
        await this.audit.record(
          {
            actor,
            entityType: 'EVENT',
            entityId: id,
            entityLabel: source.name,
            operation: 'DELETE',
            before: { deletedAt: null, canceledAt: null, replacementEventId: null },
            after: cancellation,
            metadata: { forceSlots, moved: moving.length, remaining: preview.total - moving.length },
            scope: {
              permission: Permission.Event.Delete,
              eventId: id,
              eventGroupId: source.eventGroupId,
              majorEventId: majorId,
            },
            summary: 'Atividade cancelada pela organização.',
            force: true,
          },
          tx,
        );
        await recordScheduleNotification(tx, id, now, true);
        return { ids, formIds: [...formIds], preview };
      },
      { timeout: 60000 },
    );
    this.effects.requestScheduleNoticeFlush();
    const effects = await Promise.allSettled([
      this.effects.syncEvents(result.ids),
      this.forms.emitResultsDeltas(result.formIds),
    ]);
    if (effects.some((effect) => effect.status === 'rejected')) {
      this.logger.warn('Cancelamento salvo. Falha na atualização das projeções.');
    }
    return result.preview;
  }
}
