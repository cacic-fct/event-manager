import { Permission } from '@cacic-fct/shared-permissions';
import { Injectable, Logger } from '@nestjs/common';
import type { ContentReview } from '@prisma/client';
import { ANONYMOUS_AUDIENCE, audienceContext, eventAudienceWhere } from '../audiences/audience-context';
import { EventAudienceService } from '../audiences/event-audience.service';
import { assignedNotificationUserIds } from '../authorization/permission-notification-recipients';
import { NovuNotificationsService } from '../notifications/novu-notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { MATERIAL_PERMISSIONS, PROFILE_PERMISSIONS } from './review-permissions';
import { ReviewerAccessService } from './reviewer-access.service';

@Injectable()
export class ContentReviewNotifications {
  private readonly logger = new Logger(ContentReviewNotifications.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NovuNotificationsService,
    private readonly reviewers: ReviewerAccessService,
    private readonly audiences: EventAudienceService,
  ) {}

  async notify(review: ContentReview): Promise<void> {
    try {
      const event = review.eventId
        ? await this.prisma.event.findFirst({
            where: { id: review.eventId, deletedAt: null },
            select: { id: true, eventGroupId: true, majorEventId: true },
          })
        : null;
      if (review.eventId && !event) return;

      const { access, superAdmins } = await this.reviewers.members();
      const assigned = await assignedNotificationUserIds({
        prisma: this.prisma,
        permissions: event ? MATERIAL_PERMISSIONS : PROFILE_PERMISSIONS,
        event: event ?? undefined,
      });
      const ids = new Set([...superAdmins, ...assigned.filter((id) => access.has(id))]);
      if (!ids.size) return;
      const users = await this.prisma.user.findMany({
        where: { id: { in: [...ids] } },
        select: {
          id: true,
          email: true,
          name: true,
          people: { where: { deletedAt: null }, select: { id: true }, take: 2 },
        },
      });
      const candidates = users.filter((user) => superAdmins.has(user.id) || user.people.length === 1);
      const eligible = event ? await this.visibleReviewers(event.id, candidates, superAdmins) : candidates;
      if (!eligible.length) return;
      await this.notifications.notifyContentReviewQueued({
        id: review.id,
        revision: review.revision,
        kind: event ? 'materials' : 'profile',
        recipients: eligible.map((user) => this.notifications.mapUserToRecipient(user)),
      });
    } catch {
      this.logger.warn(`Failed to notify reviewers for content review ${review.id}.`);
    }
  }

  private async visibleReviewers<T extends { id: string }>(eventId: string, users: T[], superAdmins: Set<string>) {
    const visible = (principal: typeof ANONYMOUS_AUDIENCE) =>
      audienceContext.run(principal, () =>
        this.prisma.event.findFirst({
          where: { id: eventId, deletedAt: null, AND: [eventAudienceWhere(principal)] },
          select: { id: true },
        }),
      );
    if (await visible(ANONYMOUS_AUDIENCE)) return users;
    const bypass = new Set(
      await assignedNotificationUserIds({
        prisma: this.prisma,
        permissions: [Permission.EventAudience.Bypass],
      }),
    );
    const eligible: T[] = [];
    for (const user of users) {
      if (superAdmins.has(user.id) || bypass.has(user.id)) {
        eligible.push(user);
        continue;
      }
      try {
        const principal = await this.audiences.principalForStoredUser(user.id);
        if (principal.userId === user.id && (await visible(principal))) eligible.push(user);
      } catch {
        this.logger.warn('Failed to verify event audience for a content reviewer.');
      }
    }
    return eligible;
  }
}
