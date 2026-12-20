import type {
  ScheduleSession,
  CertificateScope,
  EventTargetType,
  PublicEvent,
  PublicEventGroup,
  PublicMajorEvent,
} from '@cacic-fct/event-manager-public-contracts';

export interface CurrentUserEventAttendance {
  eventId: string;
  attendedAt: string;
  createdAt?: string;
  event?: Pick<PublicEvent, 'id' | 'majorEventId' | 'eventGroupId'> | null;
}

export interface CurrentUserMajorEventSubscription {
  canceledEvents?: ScheduleSession[];
  id: string;
  majorEventId: string;
  majorEvent: PublicMajorEvent;
  subscriptionStatus: string;
  amountPaid?: number | null;
  paymentDate?: string | null;
  paymentTier?: string | null;
  imageLicenseAgreementAccepted?: boolean;
  selectedEvents?: PublicEvent[];
  notSubscribedEvents?: PublicEvent[];
}

export interface CurrentUserEventParticipation {
  isInterested?: boolean;
  isSubscribed: boolean;
  isLecturer: boolean;
  hasIssuedCertificate: boolean;
  isSportsManager?: boolean;
}

export interface CurrentUserMajorEventFeedItem {
  id: string;
  majorEventId: string;
  majorEvent: PublicMajorEvent;
  subscriptionStatus?: string | null;
  amountPaid?: number | null;
  paymentDate?: string | null;
  paymentTier?: string | null;
  selectedEvents?: PublicEvent[];
  notSubscribedEvents?: PublicEvent[];
  sportsRepresentativeTeams?: Array<{ id: string; name: string }>;
  participation: CurrentUserEventParticipation;
}

export interface CurrentUserEventSubscription {
  eventId: string;
  event: PublicEvent;
  eventGroupSubscriptionId?: string | null;
  createdAt: string;
  imageLicenseAgreementAccepted?: boolean;
}

export interface CurrentUserEventGroupSubscription {
  id: string;
  eventGroupId: string;
  eventGroup: PublicEventGroup;
  events: PublicEvent[];
  createdAt: string;
  imageLicenseAgreementAccepted?: boolean;
}

export interface SubscribedSingleEventItem {
  __typename: 'SubscribedSingleEventItem';
  id: string;
  type: 'single';
  startDate: string;
  event: PublicEvent;
  participation: CurrentUserEventParticipation;
}

export interface SubscribedEventGroupItem {
  __typename: 'SubscribedEventGroupItem';
  id: string;
  type: 'group';
  startDate: string;
  eventGroup: PublicEventGroup;
  events: PublicEvent[];
  participation: CurrentUserEventParticipation;
}

export type SubscribedItem = SubscribedSingleEventItem | SubscribedEventGroupItem;

export interface StandaloneCertificateFolderItem {
  id: string;
  name: string;
  emoji: string;
  certificates: Certificate[];
}

export interface SubscriptionsFeed {
  majorEventItems: CurrentUserMajorEventFeedItem[];
  eventItems: SubscribedItem[];
  standaloneCertificateFolders?: StandaloneCertificateFolderItem[];
  attendances: CurrentUserEventAttendance[];
}

export interface MajorEventDetails {
  subscription: CurrentUserMajorEventSubscription | null;
  majorEvent?: PublicMajorEvent | null;
  events?: PublicEvent[];
  hasIssuedCertificate?: boolean;
  isLecturer?: boolean;
  sportsRepresentativeTeams?: Array<{ id: string; name: string }>;
  attendances: CurrentUserEventAttendance[];
}

export interface EventDetails {
  subscription: CurrentUserEventSubscription | null;
  event?: PublicEvent | null;
  hasIssuedCertificate?: boolean;
  isLecturer?: boolean;
  attendance: CurrentUserEventAttendance | null;
}

export interface EventGroupDetails {
  subscription: CurrentUserEventGroupSubscription | null;
  eventGroup?: PublicEventGroup | null;
  events?: PublicEvent[];
  hasIssuedCertificate?: boolean;
  isLecturer?: boolean;
  attendances: CurrentUserEventAttendance[];
}

export interface CertificateTemplate {
  id: string;
  name: string;
}

export interface CertificateConfig {
  id: string;
  name: string;
  scope: CertificateScope;
  certificateText?: string | null;
  certificateTemplate: CertificateTemplate;
}

export interface Certificate {
  id: string;
  configId: string;
  config: CertificateConfig;
  issuedAt: string;
  certificateTemplate: CertificateTemplate;
}

export interface CertificateTarget {
  scope: CertificateScope;
  targetId: string;
}

export interface CertificateSelectionGroup {
  targetType: EventTargetType | 'folder';
  targetId: string;
  certificates: Certificate[];
}

export interface CertificateCatalogPage {
  items: Array<Omit<CertificateSelectionGroup, 'certificates'> & { certificate: Certificate }>;
  nextCursor: string | null;
}

export interface InfoRow {
  label: string;
  value: string;
}

export interface DetailEventItem {
  event: PublicEvent;
  dateLine: string;
  statusLine: string;
  isSubscribed: boolean;
  attendanceAt?: string;
  canRegisterAttendance: boolean;
}

export interface DetailViewModel {
  canceledEvents?: ScheduleSession[];
  targetType: EventTargetType;
  targetId: string;
  typeLabel: string;
  title: string;
  emoji: string;
  dateLine: string;
  description?: string | null;
  location?: string | null;
  statusLabel?: string;
  isSubscribed: boolean;
  subscriptionStatus?: string | null;
  infoRows: InfoRow[];
  events: DetailEventItem[];
  notSubscribedEvents: DetailEventItem[];
  certificateTargets: CertificateTarget[];
  shouldIssueCertificate: boolean;
  certificateIssuanceEnabled?: boolean;
  canViewOrganizerInfo?: boolean;
  sportsTournamentId?: string;
  sportsRepresentativeTeams: Array<{ id: string; name: string }>;
  buttonText?: string | null;
  buttonLink?: string | null;
}
