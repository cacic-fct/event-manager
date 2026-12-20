import type {
  EventTargetType,
  PublicEvent,
  PublicEventGroup,
  PublicMajorEvent,
} from '@cacic-fct/event-manager-public-contracts';
import {
  compareIsoDateAsc,
  formatCreditMinutes,
  formatCurrency,
  formatDateRange,
  formatDateTime,
  formatEventsDateRange,
  formatStatusLine,
  getAttendanceByEventId,
  getContactLabel,
  getEventAttendanceStatusLabel,
  getEventGroupCertificateLabel,
  getEventTypeLabel,
  getSubscriptionStatusLabel,
  getSubscriptionStatusSummaryLabel,
  isOnlineAttendanceRegistrationOpen,
  joinUnique,
} from './attendance-formatters';
import {
  CertificateTarget,
  CurrentUserEventAttendance,
  CurrentUserMajorEventSubscription,
  DetailEventItem,
  DetailViewModel,
  EventDetails,
  EventGroupDetails,
  InfoRow,
  MajorEventDetails,
} from './attendance-models';

type DetailViewModelInput =
  | { eventType: 'event'; details: EventDetails }
  | { eventType: 'event-group'; details: EventGroupDetails }
  | { eventType: 'major-event'; details: MajorEventDetails };

export function parseEventTargetType(value: string | null): EventTargetType | null {
  if (value === 'event' || value === 'event-group' || value === 'major-event') {
    return value;
  }

  return null;
}

export function buildDetailViewModel(input: DetailViewModelInput): DetailViewModel | null {
  switch (input.eventType) {
    case 'event':
      return buildEventDetail(input.details);
    case 'event-group':
      return buildEventGroupDetail(input.details);
    case 'major-event':
      return buildMajorEventDetail(input.details);
  }
}

export function buildEventDetail(details: EventDetails): DetailViewModel | null {
  const subscription = details.subscription;
  const event = subscription?.event ?? details.event;
  if (!event || (!subscription && !details.attendance && !details.hasIssuedCertificate && !details.isLecturer)) {
    return null;
  }

  const isSubscribed = Boolean(subscription);
  const eventItem = buildEventItem(event, details.attendance, isSubscribed);

  return {
    targetType: 'event',
    targetId: event.id,
    typeLabel: getEventTypeLabel(event.type),
    title: event.name,
    emoji: event.emoji,
    dateLine: eventItem.dateLine,
    description: event.description ?? event.shortDescription,
    location: event.locationDescription,
    statusLabel: getEventStatusLabel(details, isSubscribed),
    isSubscribed,
    infoRows: eventInfoRows(event, isSubscribed ? eventItem.statusLine : null),
    events: [eventItem],
    notSubscribedEvents: [],
    certificateTargets:
      event.shouldIssueCertificate || details.hasIssuedCertificate ? [{ scope: 'EVENT', targetId: event.id }] : [],
    shouldIssueCertificate: Boolean(event.shouldIssueCertificate || details.hasIssuedCertificate),
    certificateIssuanceEnabled: Boolean(event.shouldIssueCertificate),
    canViewOrganizerInfo: Boolean(details.isLecturer),
    sportsRepresentativeTeams: [],
    buttonText: event.buttonText,
    buttonLink: event.buttonLink,
  };
}

export function buildEventGroupDetail(details: EventGroupDetails): DetailViewModel | null {
  const subscription = details.subscription;
  const eventGroup = subscription?.eventGroup ?? details.eventGroup;
  const rawEvents = subscription?.events ?? details.events ?? [];
  if (
    !eventGroup ||
    (!subscription && details.attendances.length === 0 && !details.hasIssuedCertificate && !details.isLecturer)
  ) {
    return null;
  }

  const attendanceByEventId = getAttendanceByEventId(details.attendances);
  const isSubscribed = Boolean(subscription);
  const events = sortEvents(rawEvents);
  const eventItems = events.map((event) => buildEventItem(event, attendanceByEventId.get(event.id), isSubscribed));
  const certificateTargets = getEventGroupCertificateTargets(eventGroup, events);
  const certificateIssuanceEnabled = certificateTargets.length > 0;
  if (certificateTargets.length === 0 && details.hasIssuedCertificate) {
    certificateTargets.push({ scope: 'EVENT_GROUP', targetId: eventGroup.id });
  }

  return {
    targetType: 'event-group',
    targetId: eventGroup.id,
    typeLabel: 'Grupo de eventos',
    title: eventGroup.name,
    emoji: eventGroup.emoji,
    dateLine: formatEventsDateRange(events),
    description: joinUnique(
      events
        .map((event) => event.shortDescription ?? event.description)
        .filter((description): description is string => Boolean(description)),
    ),
    location: joinUnique(
      events.map((event) => event.locationDescription).filter((location): location is string => Boolean(location)),
    ),
    statusLabel: isSubscribed
      ? getGroupedStatusLine(eventItems)
      : details.isLecturer
        ? 'Ministrante'
        : details.hasIssuedCertificate
          ? 'Certificado emitido'
          : getGroupedStatusLine(eventItems),
    isSubscribed,
    infoRows: eventGroupInfoRows(eventGroup, events),
    events: eventItems,
    notSubscribedEvents: [],
    certificateTargets,
    shouldIssueCertificate: certificateTargets.length > 0,
    certificateIssuanceEnabled,
    canViewOrganizerInfo: Boolean(details.isLecturer),
    sportsRepresentativeTeams: [],
  };
}

export function buildMajorEventDetail(details: MajorEventDetails): DetailViewModel | null {
  const subscription = details.subscription;
  const majorEvent = subscription?.majorEvent ?? details.majorEvent;
  if (
    !majorEvent ||
    (!subscription && details.attendances.length === 0 && !details.hasIssuedCertificate && !details.isLecturer)
  ) {
    return null;
  }

  const attendanceByEventId = getAttendanceByEventId(details.attendances);
  const selectedEvents = sortEvents(
    subscription?.selectedEvents ?? details.events?.filter((event) => attendanceByEventId.has(event.id)) ?? [],
  );
  const notSubscribedEvents = sortEvents(subscription?.notSubscribedEvents ?? []);
  const hasActiveSubscription = Boolean(subscription && subscription.subscriptionStatus !== 'CANCELED');
  const eventItems = selectedEvents.map((event) =>
    buildEventItem(event, attendanceByEventId.get(event.id), hasActiveSubscription),
  );
  const notSubscribedEventItems = notSubscribedEvents.map((event) =>
    buildEventItem(event, attendanceByEventId.get(event.id), false),
  );

  return {
    targetType: 'major-event',
    targetId: majorEvent.id,
    typeLabel: 'Grande evento',
    title: majorEvent.name,
    emoji: majorEvent.emoji,
    dateLine: formatDateRange(majorEvent.startDate, majorEvent.endDate),
    description: majorEvent.description,
    statusLabel: subscription
      ? getSubscriptionStatusSummaryLabel(subscription.subscriptionStatus)
      : details.isLecturer
        ? 'Ministrante'
        : details.hasIssuedCertificate
          ? 'Certificado emitido'
          : getGroupedStatusLine(eventItems),
    subscriptionStatus: subscription?.subscriptionStatus,
    isSubscribed: Boolean(subscription),
    infoRows: majorEventInfoRows(majorEvent, subscription),
    events: eventItems,
    canceledEvents: subscription?.canceledEvents,
    notSubscribedEvents: notSubscribedEventItems,
    certificateTargets:
      majorEvent.shouldIssueCertificate || details.hasIssuedCertificate
        ? [{ scope: 'MAJOR_EVENT', targetId: majorEvent.id }]
        : [],
    shouldIssueCertificate: Boolean(majorEvent.shouldIssueCertificate || details.hasIssuedCertificate),
    certificateIssuanceEnabled: Boolean(
      majorEvent.shouldIssueCertificate ||
        [...selectedEvents, ...notSubscribedEvents].some((event) => event.shouldIssueCertificate),
    ),
    canViewOrganizerInfo: Boolean(details.isLecturer),
    sportsTournamentId: majorEvent.sportsTournament?.id,
    sportsRepresentativeTeams: details.sportsRepresentativeTeams ?? [],
    buttonText: majorEvent.buttonText,
    buttonLink: majorEvent.buttonLink,
  };
}

export function buildEventItem(
  event: PublicEvent,
  attendance: CurrentUserEventAttendance | null | undefined,
  isSubscribed: boolean,
): DetailEventItem {
  const statusLine = formatStatusLine([
    getEventAttendanceStatusLabel(attendance),
    isSubscribed ? 'Inscrito' : 'Não inscrito',
  ]);

  return {
    event,
    dateLine: formatDateRange(event.startDate, event.endDate),
    statusLine,
    isSubscribed,
    attendanceAt: attendance?.attendedAt,
    canRegisterAttendance: !attendance && isOnlineAttendanceRegistrationOpen(event),
  };
}

export function getEventGroupCertificateTargets(group: PublicEventGroup, events: PublicEvent[]): CertificateTarget[] {
  const targets: CertificateTarget[] = [];

  if (!group.shouldIssueCertificate) {
    return targets;
  }

  if (group.shouldIssuePartialCertificate) {
    targets.push({ scope: 'EVENT_GROUP', targetId: group.id });
  }

  if (group.shouldIssueCertificateForEachEvent) {
    for (const event of events) {
      if (event.shouldIssueCertificate) {
        targets.push({ scope: 'EVENT', targetId: event.id });
      }
    }
  }

  if (targets.length === 0 && group.shouldIssueCertificate && !group.shouldIssueCertificateForEachEvent) {
    targets.push({ scope: 'EVENT_GROUP', targetId: group.id });
  }

  return targets;
}

function getEventStatusLabel(details: EventDetails, isSubscribed: boolean): string {
  if (details.hasIssuedCertificate) {
    return 'Certificado emitido';
  }

  if (details.attendance) {
    return 'Presença registrada';
  }

  if (details.isLecturer && !isSubscribed) {
    return 'Ministrante';
  }

  return isSubscribed ? 'Inscrito' : 'Participação registrada';
}

function eventInfoRows(event: PublicEvent, statusLine: string | null): InfoRow[] {
  return cleanRows([
    statusLine ? { label: 'Status', value: statusLine } : undefined,
    {
      label: 'Data',
      value: formatDateRange(event.startDate, event.endDate),
    },
    { label: 'Tipo', value: getEventTypeLabel(event.type) },
    event.creditMinutes
      ? {
          label: 'Carga horária',
          value: formatCreditMinutes(event.creditMinutes),
        }
      : undefined,
    event.locationDescription ? { label: 'Local', value: event.locationDescription } : undefined,
    event.slots ? { label: 'Vagas', value: String(event.slots) } : undefined,
    event.majorEvent?.name ? { label: 'Grande evento', value: event.majorEvent.name } : undefined,
    event.eventGroup?.name ? { label: 'Grupo', value: event.eventGroup.name } : undefined,
  ]);
}

function eventGroupInfoRows(group: PublicEventGroup, events: PublicEvent[]): InfoRow[] {
  const totalCreditMinutes = events.reduce((total, event) => total + (event.creditMinutes ?? 0), 0);

  return cleanRows([
    { label: 'Eventos', value: String(events.length) },
    { label: 'Datas', value: formatEventsDateRange(events) },
    totalCreditMinutes > 0
      ? {
          label: 'Carga horária total',
          value: formatCreditMinutes(totalCreditMinutes),
        }
      : undefined,
    {
      label: 'Certificados',
      value: getEventGroupCertificateLabel(group),
    },
  ]);
}

function majorEventInfoRows(
  majorEvent: PublicMajorEvent,
  subscription: CurrentUserMajorEventSubscription | null,
): InfoRow[] {
  return cleanRows([
    {
      label: 'Evento',
      value: formatDateRange(majorEvent.startDate, majorEvent.endDate),
    },
    majorEvent.subscriptionStartDate && majorEvent.subscriptionEndDate
      ? {
          label: 'Inscrições',
          value: formatDateRange(majorEvent.subscriptionStartDate, majorEvent.subscriptionEndDate),
        }
      : undefined,
    subscription
      ? {
          label: 'Status',
          value: getSubscriptionStatusLabel(subscription.subscriptionStatus),
        }
      : undefined,
    subscription?.paymentDate
      ? {
          label: 'Status atualizado em',
          value: formatDateTime(subscription.paymentDate),
        }
      : undefined,
    subscription?.amountPaid !== null && subscription?.amountPaid !== undefined
      ? {
          label: 'Valor registrado',
          value: formatCurrency(subscription.amountPaid),
        }
      : undefined,
    subscription?.paymentTier ? { label: 'Categoria', value: subscription.paymentTier } : undefined,
    majorEvent.maxCoursesPerAttendee
      ? {
          label: 'Limite de minicursos',
          value: String(majorEvent.maxCoursesPerAttendee),
        }
      : undefined,
    majorEvent.maxLecturesPerAttendee
      ? {
          label: 'Limite de palestras',
          value: String(majorEvent.maxLecturesPerAttendee),
        }
      : undefined,
    majorEvent.contactInfo
      ? {
          label: getContactLabel(majorEvent.contactType),
          value: majorEvent.contactInfo,
        }
      : undefined,
  ]);
}

function getGroupedStatusLine(eventItems: DetailEventItem[]): string {
  const attendedCount = eventItems.filter((item) => item.attendanceAt).length;

  if (attendedCount === 0) {
    return 'Inscrito';
  } else if (attendedCount === eventItems.length) {
    return 'Presente';
  } else {
    return `Presente em ${attendedCount} de ${eventItems.length} eventos`;
  }
}

function sortEvents(events: PublicEvent[]): PublicEvent[] {
  return [...events].sort((left, right) => compareIsoDateAsc(left.startDate, right.startDate));
}

function cleanRows(rows: Array<InfoRow | undefined>): InfoRow[] {
  return rows.filter((row): row is InfoRow => Boolean(row?.value));
}
