import { Permission } from '@cacic-fct/shared-permissions';
import { jest } from '@jest/globals';
import type { ContentReview } from '@prisma/client';
import { ANONYMOUS_AUDIENCE, audienceContext } from '../audiences/audience-context';
import { ContentReviewNotifications } from './content-review-notifications.service';

function setup() {
  const members = jest.fn(async () => ({
    access: new Set(['reviewer', 'denied', 'ambiguous', 'unassigned']),
    superAdmins: new Set(['super']),
  }));
  const roles = [
    { id: 'profile', permission: Permission.LecturerProfile.Review },
    { id: 'materials', permission: Permission.Event.Update },
  ];
  const assignments = jest.fn(async ({ where }: { where: { roleId: { in: string[] } } }) => {
    if (!where.roleId.in.length) return [];
    return ['reviewer', 'denied', 'ambiguous', 'no-access', 'reviewer'].map((userId) => ({
      person: { userId, deletedAt: null },
    }));
  });
  const event = { id: 'event', eventGroupId: 'group', majorEventId: null };
  const prisma = {
    eventManagerRole: {
      findMany: async () => roles.map(({ id, permission }) => ({ id, permissions: [{ permission }], parentLinks: [] })),
    },
    eventManagerRoleAssignment: { findMany: assignments },
    user: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => ({ id, people: id === 'ambiguous' ? [{}, {}] : [{}] })),
    },
    event: {
      findFirst: async () => {
        const principal = audienceContext.getStore();
        return !principal || principal.userId === 'reviewer' ? event : null;
      },
    },
  };
  const notifyContentReviewQueued = jest.fn();
  const notifications = {
    notifyContentReviewQueued,
    mapUserToRecipient: ({ id }: { id: string }) => ({ subscriberId: id }),
  };
  const audiences = {
    principalForStoredUser: async (userId: string) => ({ ...ANONYMOUS_AUDIENCE, userId }),
  };
  const service = new ContentReviewNotifications(
    prisma as never,
    notifications as never,
    { members } as never,
    audiences as never,
  );
  const notify = (eventId: string | null) => service.notify({ id: 'review', revision: 2, eventId } as ContentReview);
  return { notify, notifyContentReviewQueued, members, assignments };
}

describe('content review notifications', () => {
  it('requires access and a unique person with a profile grant, or super-admin', async () => {
    const { notify, notifyContentReviewQueued, assignments } = setup();
    await notify(null);
    expect(assignments.mock.calls[0][0].where.roleId.in).toEqual(['profile']);
    expect(notifyContentReviewQueued).toHaveBeenCalledWith({
      id: 'review',
      revision: 2,
      kind: 'profile',
      recipients: [{ subscriberId: 'super' }, { subscriberId: 'reviewer' }, { subscriberId: 'denied' }],
    });
  });

  it('checks the material scope and recipient audience independently of the submitter', async () => {
    const { notify, notifyContentReviewQueued, assignments } = setup();
    await notify('event');
    expect(assignments.mock.calls[0][0].where).toMatchObject({
      roleId: { in: ['materials'] },
      scopes: {
        some: {
          OR: [
            { scope: 'GLOBAL' },
            { scope: 'EVENT', eventId: 'event' },
            { scope: 'EVENT_GROUP', eventGroupId: 'group' },
          ],
        },
      },
    });
    expect(notifyContentReviewQueued).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'materials',
        recipients: [{ subscriberId: 'super' }, { subscriberId: 'reviewer' }],
      }),
    );
  });

  it('skips delivery when access cannot be verified without failing the submission', async () => {
    const { members, notify, notifyContentReviewQueued } = setup();
    members.mockRejectedValueOnce(new Error('Unavailable'));
    await expect(notify(null)).resolves.toBeUndefined();
    expect(notifyContentReviewQueued).not.toHaveBeenCalled();
  });
});
