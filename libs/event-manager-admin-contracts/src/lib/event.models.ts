import type { AttendanceEligibility, EventAudience } from '@cacic-fct/event-manager-public-contracts';
import type { Person } from './people.models';
export type EventType = 'MINICURSO' | 'PALESTRA' | 'OTHER';
export type PublicationState = 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'UNPUBLISHED';
export type PublicationTargetType = 'EVENT' | 'EVENT_GROUP' | 'MAJOR_EVENT';
export type ContactType = 'EMAIL' | 'PHONE' | 'WHATSAPP' | 'OTHER';
export type PriceType = 'SINGLE' | 'TIERED';

export interface EventSummary {
  isSportsMatch?: boolean;
  id: string;
  eventGroupId: string | null;
  startDate: string;
  endDate: string;
  createdAt: string;
  name: string;
  majorEvent?: Pick<MajorEvent, 'id' | 'name'> | null;
}

export interface MajorEvent {
  audience?: EventAudience;
  audienceCourseCodes?: string[];
  audienceInvitations?: EventAudienceInvitation[];
  interestEnabled?: boolean;
  attendanceEligibility?: AttendanceEligibility | null;
  id: string;
  name: string;
  emoji: string;
  startDate: string;
  endDate: string;
  sportsTournament?: { id: string } | null;
  description?: string | null;
  subscriptionStartDate?: string | null;
  subscriptionEndDate?: string | null;
  requiresImageLicenseAgreement?: boolean;
  maxCoursesPerAttendee?: number | null;
  maxLecturesPerAttendee?: number | null;
  maxUncategorizedPerAttendee?: number | null;
  rankedSubscriptionEnabled?: boolean | null;
  buttonText?: string | null;
  buttonLink?: string | null;
  contactInfo?: string | null;
  contactType?: ContactType | null;
  isPaymentRequired: boolean;
  shouldIssueCertificateForNonPayingAttendees: boolean;
  shouldIssueCertificateForNonSubscribedAttendees: boolean;
  additionalPaymentInfo?: string | null;
  paymentInfo?: PaymentInfo | null;
  majorEventPrices: MajorEventPrice[];
  publicationState: PublicationState;
  scheduledPublishAt?: string | null;
  publishedAt?: string | null;
  unpublishedAt?: string | null;
  deletedAt?: string | null;
  createdAt: string;
  createdById?: string | null;
  updatedAt: string;
  updatedById?: string | null;
}

export interface PaymentInfo {
  id: string;
  bankName: string;
  agency: string;
  account: string;
  holder: string;
  document: string;
  pixKey?: string | null;
  pixCity?: string | null;
  majorEventId: string;
}

export interface MajorEventPriceTier {
  id: string;
  name: string;
  value: number;
  includesEventRegistration?: boolean;
  includesSportsRegistration: boolean;
  restrictEventSelection?: boolean;
  allowedEventIds?: string[];
  customizeSubscriptionLimits?: boolean;
  maxCoursesPerAttendee?: number | null;
  maxLecturesPerAttendee?: number | null;
  maxUncategorizedPerAttendee?: number | null;
}

export interface MajorEventPrice {
  id: string;
  type: PriceType;
  tiers: MajorEventPriceTier[];
}

export interface EventGroup {
  audience?: EventAudience;
  audienceCourseCodes?: string[];
  audienceInvitations?: EventAudienceInvitation[];
  majorEventId?: string | null;
  interestEnabled?: boolean;
  attendanceEligibility?: AttendanceEligibility | null;
  isSportsCategory?: boolean;
  id: string;
  name: string;
  emoji: string;
  requiresImageLicenseAgreement?: boolean;
  shouldIssueCertificate: boolean;
  shouldIssueCertificateForNonPayingAttendees: boolean;
  shouldIssueCertificateForNonSubscribedAttendees: boolean;
  shouldIssueCertificateForEachEvent: boolean;
  shouldIssuePartialCertificate: boolean;
  deletedAt?: string | null;
  createdAt: string;
  createdById?: string | null;
  updatedAt: string;
  updatedById?: string | null;
}

export interface Event {
  canceledAt?: string | null;
  audience?: EventAudience;
  audienceCourseCodes?: string[];
  audienceInvitations?: EventAudienceInvitation[];
  interestEnabled?: boolean;
  attendanceEligibility?: AttendanceEligibility | null;
  isSportsMatch?: boolean;
  id: string;
  name: string;
  creditMinutes?: number | null;
  startDate: string;
  endDate: string;
  emoji: string;
  type: EventType;
  description?: string | null;
  shortDescription?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  locationDescription?: string | null;
  locationName?: string | null;
  locationInternalNotes?: string | null;
  isVirtual?: boolean;
  majorEventId?: string | null;
  majorEvent?: MajorEvent | null;
  eventGroupId?: string | null;
  eventGroup?: EventGroup | null;
  allowSubscription: boolean;
  requiresImageLicenseAgreement?: boolean;
  subscriptionStartDate?: string | null;
  subscriptionEndDate?: string | null;
  slots?: number | null;
  autoSubscribe: boolean;
  shouldIssueCertificate: boolean;
  shouldIssueCertificateForNonPayingAttendees: boolean;
  shouldIssueCertificateForNonSubscribedAttendees: boolean;
  regularAttendancePriceTierIds?: string[];
  shouldCollectAttendance: boolean;
  shouldAllowOralAttendance: boolean;
  isOnlineAttendanceAllowed: boolean;
  shouldProvideSubscriberListToLecturer?: boolean;
  onlineAttendanceCode?: string | null;
  onlineAttendanceStartDate?: string | null;
  onlineAttendanceEndDate?: string | null;
  isPubliclyListed: boolean;
  displayLecturerProfile: boolean;
  publicationState: PublicationState;
  scheduledPublishAt?: string | null;
  publishedAt?: string | null;
  unpublishedAt?: string | null;
  youtubeCode?: string | null;
  twitchChannel?: string | null;
  buttonText?: string | null;
  buttonLink?: string | null;
  deletedAt?: string | null;
  createdAt: string;
  createdById?: string | null;
  updatedAt: string;
  updatedById?: string | null;
}

export interface EventAudienceInvitation {
  personId: string;
  person: Pick<Person, 'id' | 'name' | 'email'> | null;
}

export interface EventDraft {
  id: string;
  sourceEventId: string;
  name: string;
  payloadJson: string;
  createdById?: string | null;
  createdByName?: string | null;
  createdByEmail?: string | null;
  updatedById?: string | null;
  updatedByName?: string | null;
  updatedByEmail?: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface PlacePreset {
  internalNotes?: string | null;
  id: string;
  name: string;
  latitude?: number | null;
  longitude?: number | null;
  locationDescription?: string | null;
  deletedAt?: string | null;
  createdAt: string;
  createdById?: string | null;
  updatedAt: string;
  updatedById?: string | null;
}

export interface MajorEventInput {
  audience?: EventAudience;
  audienceCourseCodes?: string[];
  invitationPersonIds?: string[];
  interestEnabled?: boolean;
  attendanceEligibility?: AttendanceEligibility | null;
  publishAfterUpdate?: boolean;
  id?: string;
  name?: string;
  emoji?: string;
  startDate?: string;
  endDate?: string;
  description?: string | null;
  subscriptionStartDate?: string | null;
  subscriptionEndDate?: string | null;
  requiresImageLicenseAgreement?: boolean;
  maxCoursesPerAttendee?: number | null;
  maxLecturesPerAttendee?: number | null;
  maxUncategorizedPerAttendee?: number | null;
  rankedSubscriptionEnabled?: boolean | null;
  buttonText?: string | null;
  buttonLink?: string | null;
  contactInfo?: string | null;
  contactType?: ContactType | null;
  isPaymentRequired?: boolean;
  shouldIssueCertificateForNonPayingAttendees?: boolean;
  shouldIssueCertificateForNonSubscribedAttendees?: boolean;
  additionalPaymentInfo?: string | null;
  paymentInfo?: PaymentInfoInput | null;
  price?: MajorEventPriceInput | null;
}

export interface MajorEventClonePartsInput {
  certificateConfig?: boolean;
  subscriptionSettings?: boolean;
  paymentSettings?: boolean;
}

export interface MajorEventCloneInput {
  name?: string;
  parts?: MajorEventClonePartsInput;
}

export interface PaymentInfoInput {
  bankName: string;
  agency: string;
  account: string;
  holder: string;
  document: string;
  pixKey?: string;
  pixCity?: string;
}

export interface PriceTierInput {
  id?: string;
  name: string;
  value: number;
  includesEventRegistration?: boolean;
  includesSportsRegistration?: boolean;
  restrictEventSelection?: boolean;
  allowedEventIds?: string[];
  customizeSubscriptionLimits?: boolean;
  maxCoursesPerAttendee?: number | null;
  maxLecturesPerAttendee?: number | null;
  maxUncategorizedPerAttendee?: number | null;
}

export interface MajorEventPriceInput {
  type: PriceType;
  tiers: PriceTierInput[];
}

export interface EventGroupInput {
  majorEventId?: string | null;
  audience?: EventAudience;
  audienceCourseCodes?: string[];
  invitationPersonIds?: string[];
  interestEnabled?: boolean;
  attendanceEligibility?: AttendanceEligibility | null;
  id?: string;
  name?: string;
  emoji?: string;
  requiresImageLicenseAgreement?: boolean;
  shouldIssueCertificate?: boolean;
  shouldIssueCertificateForNonPayingAttendees?: boolean;
  shouldIssueCertificateForNonSubscribedAttendees?: boolean;
  shouldIssueCertificateForEachEvent?: boolean;
  shouldIssuePartialCertificate?: boolean;
}

export interface EventGroupClonePartsInput {
  certificateConfig?: boolean;
}

export interface EventGroupCloneInput {
  name?: string;
  parts?: EventGroupClonePartsInput;
}

export interface EventInput {
  audience?: EventAudience;
  audienceCourseCodes?: string[];
  invitationPersonIds?: string[];
  interestEnabled?: boolean;
  attendanceEligibility?: AttendanceEligibility | null;
  publishAfterUpdate?: boolean;
  id?: string;
  name?: string;
  creditMinutes?: number | null;
  startDate?: string;
  endDate?: string;
  emoji?: string;
  type?: EventType;
  description?: string | null;
  shortDescription?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  locationDescription?: string | null;
  locationName?: string | null;
  locationInternalNotes?: string | null;
  isVirtual?: boolean;
  majorEventId?: string | null;
  eventGroupId?: string | null;
  allowSubscription?: boolean;
  requiresImageLicenseAgreement?: boolean;
  subscriptionStartDate?: string | null;
  subscriptionEndDate?: string | null;
  slots?: number | null;
  autoSubscribe?: boolean;
  shouldIssueCertificate?: boolean;
  shouldIssueCertificateForNonPayingAttendees?: boolean;
  shouldIssueCertificateForNonSubscribedAttendees?: boolean;
  regularAttendancePriceTierIds?: string[];
  shouldCollectAttendance?: boolean;
  shouldAllowOralAttendance?: boolean;
  isOnlineAttendanceAllowed?: boolean;
  shouldProvideSubscriberListToLecturer?: boolean;
  onlineAttendanceCode?: string | null;
  onlineAttendanceStartDate?: string | null;
  onlineAttendanceEndDate?: string | null;
  isPubliclyListed?: boolean;
  displayLecturerProfile?: boolean;
  youtubeCode?: string | null;
  twitchChannel?: string | null;
  buttonText?: string | null;
  buttonLink?: string | null;
  lecturerPersonIds?: string[] | null;
  attendanceCollectorPersonIds?: string[] | null;
}

export interface EventClonePartsInput {
  lecturers?: boolean;
  certificateConfig?: boolean;
  subscriptionSettings?: boolean;
  attendanceSettings?: boolean;
  attendances?: boolean;
  place?: boolean;
  visibility?: boolean;
}

export interface EventCloneInput {
  name?: string;
  parts?: EventClonePartsInput;
}

export interface PlacePresetInput {
  internalNotes?: string | null;
  name?: string;
  latitude?: number | null;
  longitude?: number | null;
  locationDescription?: string | null;
  locationName?: string | null;
  locationInternalNotes?: string | null;
  isVirtual?: boolean;
}

export interface ImpactScenario {
  startDate: string;
  endDate: string;
  conflicts: number;
  newConflicts: number;
  resolved: number;
  rooms: string[];
  speakers: string[];
}

export interface ScheduleImpact {
  sessions: number;
  participants: number;
  pending: number;
  scoped: boolean;
  warnings: string[];
  scenarios: ImpactScenario[];
}

export interface EventCancellationPreview {
  revision: string;
  name: string;
  replacementName?: string | null;
  replacementStart?: string | null;
  total: number;
  moving: number;
  blocked: { reason: string; count: number }[];
}
