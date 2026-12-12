import { notificationAudit } from '../notifications/notification-audit';
import { Permission } from '@cacic-fct/shared-permissions';
import { AuditLogEntityType, AuditLogOperation } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { type AuditRecordOptions } from '../audit-log/audit-log.types';
import { type EventFormRecord, type EventFormResponseRecord } from './event-form-records';

export function eventFormAuditRecord(
  form: EventFormRecord,
  operation: AuditLogOperation,
  actor: AuditRecordOptions['actor'],
  before: EventFormRecord | null,
  after: EventFormRecord | null,
  summary: string,
): AuditRecordOptions {
  return {
    entityType: AuditLogEntityType.EVENT_FORM,
    metadata: actor && after ? formNotificationMetadata(before, after) : undefined,
    entityId: form.id,
    entityLabel: form.name,
    operation,
    actor,
    before: before ? eventFormAuditSnapshot(before) : null,
    after: after ? eventFormAuditSnapshot(after) : null,
    summary,
    scope: {
      permission: eventFormPermissionForOperation(operation),
      ...eventFormAuditScope(form),
    },
  };
}

function formNotificationMetadata(before: EventFormRecord | null, after: EventFormRecord) {
  if (after.deletedAt) return undefined;
  const publicationChanged =
    before?.publicationState !== after.publicationState ||
    before?.scheduledPublishAt?.getTime() !== after.scheduledPublishAt?.getTime() ||
    before?.publishedAt?.getTime() !== after.publishedAt?.getTime();
  const publishing = publicationChanged && ['PUBLISHED', 'SCHEDULED'].includes(after.publicationState);
  const previousLinks = new Map(before?.links.map((link) => [link.id, link]));
  const targets = after.links.filter((link) => {
    if (!link.notifyOnPublish || link.lastNotifiedAt) return false;
    const previous = previousLinks.get(link.id);
    return (
      publishing ||
      !previous?.notifyOnPublish ||
      previous.lastNotifiedAt ||
      previous.eventId !== link.eventId ||
      previous.majorEventId !== link.majorEventId ||
      !isDeepStrictEqual(previous.audiences, link.audiences)
    );
  });
  if (!targets.length) return undefined;

  const decision = after.publicationState === 'PUBLISHED' ? 'REQUESTED' : 'CONFIGURED';
  return {
    ...notificationAudit('eventFormAvailable', 'ELIGIBLE_PEOPLE', decision),
    targets: targets.map(({ id, audiences, eventId, majorEventId }) => ({
      linkId: id,
      audiences,
      eventId,
      majorEventId,
    })),
  };
}

export function eventFormResponseAuditRecord(
  form: EventFormRecord,
  response: EventFormResponseRecord,
  operation: AuditLogOperation,
  actor: AuditRecordOptions['actor'],
  before: EventFormResponseRecord | null,
): AuditRecordOptions {
  const answersChanged = before === null || !isDeepStrictEqual(before.answers, response.answers);
  return {
    entityType: AuditLogEntityType.EVENT_FORM_RESPONSE,
    entityId: response.id,
    entityLabel: form.name,
    operation,
    actor,
    before: before ? eventFormResponseAuditSnapshot(before) : null,
    after: eventFormResponseAuditSnapshot(response),
    summary:
      operation === AuditLogOperation.CREATE
        ? `Resposta enviada para o formulário "${form.name}".`
        : `Resposta atualizada no formulário "${form.name}".`,
    scope: {
      permission: Permission.EventForm.Results,
      eventId: response.eventId,
      majorEventId: response.majorEventId,
    },
    metadata: {
      formId: form.id,
      linkId: response.linkId,
      responseSource: response.source,
      answersChanged,
    },
    force: answersChanged,
  };
}

function eventFormPermissionForOperation(operation: AuditLogOperation): Permission {
  switch (operation) {
    case AuditLogOperation.CREATE:
      return Permission.EventForm.Create;
    case AuditLogOperation.DELETE:
      return Permission.EventForm.Delete;
    default:
      return Permission.EventForm.Update;
  }
}

function eventFormAuditSnapshot(form: EventFormRecord): Record<string, unknown> {
  return {
    id: form.id,
    name: form.name,
    description: form.description,
    descriptionImages: eventFormImageReferenceSnapshot(form.descriptionImages),
    ownerEventId: form.ownerEventId,
    ownerMajorEventId: form.ownerMajorEventId,
    elements: form.elements,
    sigilo: form.sigilo,
    responseMode: form.responseMode,
    resultsPublic: form.resultsPublic,
    resultsLive: form.resultsLive,
    allowResponseEdits: form.allowResponseEdits,
    publicationState: form.publicationState,
    scheduledPublishAt: form.scheduledPublishAt,
    publishedAt: form.publishedAt,
    unpublishedAt: form.unpublishedAt,
    deletedAt: form.deletedAt,
    links: form.links.map((link) => ({
      id: link.id,
      targetType: link.targetType,
      eventId: link.eventId,
      majorEventId: link.majorEventId,
      priceTierIds: link.priceTiers?.map(({ priceTierId }) => priceTierId) ?? [],
      audiences: link.audiences,
      insertInSubscriptionFlow: link.insertInSubscriptionFlow,
      requiredInSubscriptionFlow: link.requiredInSubscriptionFlow,
      displayOrder: link.displayOrder,
      availableFrom: link.availableFrom,
      availableUntil: link.availableUntil,
      notifyOnPublish: link.notifyOnPublish,
      allowLecturerManualPublish: link.allowLecturerManualPublish,
      deletedAt: link.deletedAt,
    })),
  };
}

function eventFormResponseAuditSnapshot(response: EventFormResponseRecord): Record<string, unknown> {
  return {
    id: response.id,
    formId: response.formId,
    personId: response.personId,
    linkId: response.linkId,
    targetType: response.targetType,
    eventId: response.eventId,
    majorEventId: response.majorEventId,
    source: response.source,
    submittedAt: response.submittedAt,
    updatedAt: response.updatedAt,
  };
}

function eventFormImageReferenceSnapshot(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((image): Record<string, unknown>[] => {
    if (!image || typeof image !== 'object' || Array.isArray(image)) {
      return [];
    }
    const reference = image as Record<string, unknown>;
    if (typeof reference['id'] !== 'string') {
      return [];
    }
    return [
      {
        id: reference['id'],
        ...(typeof reference['altText'] === 'string' ? { altText: reference['altText'] } : {}),
        ...(typeof reference['caption'] === 'string' ? { caption: reference['caption'] } : {}),
      },
    ];
  });
}

function eventFormAuditScope(form: EventFormRecord): {
  eventId?: string | null;
  majorEventId?: string | null;
  eventGroupId?: string | null;
} {
  if (form.ownerEventId) {
    return {
      eventId: form.ownerEventId,
      majorEventId: form.ownerEvent?.majorEventId ?? null,
      eventGroupId: form.ownerEvent?.eventGroupId ?? null,
    };
  }
  if (form.ownerMajorEventId) {
    return { majorEventId: form.ownerMajorEventId };
  }
  if (form.links.length !== 1) {
    return {};
  }

  const link = form.links[0];
  if (link.eventId) {
    return {
      eventId: link.eventId,
      majorEventId: link.event?.majorEventId ?? null,
      eventGroupId: link.event?.eventGroupId ?? null,
    };
  }
  if (link.majorEventId) {
    return { majorEventId: link.majorEventId };
  }
  return {};
}
