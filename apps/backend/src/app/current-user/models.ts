import { ScheduleSession } from './recovery/models';
import {
  AuthenticatedUser as AuthenticatedUserObject,
  Certificate,
  Person,
  SubmitEventFormResponseInput,
  User,
} from '@cacic-fct/shared-data-types';
import type { DefaultRedirectRoute as SharedDefaultRedirectRoute } from '@cacic-fct/event-manager-public-contracts/types';
import { Field, InputType, Int, ObjectType, registerEnumType } from '@nestjs/graphql';
import { PublicEvent, PublicEventGroup, PublicMajorEvent } from '../public-events/models';

export enum DefaultRedirectRoute {
  MENU = 'MENU',
  CALENDAR = 'CALENDAR',
  MAJOR_EVENT = 'MAJOR_EVENT',
  WALLET = 'WALLET',
}

type Assert<T extends true> = T;
type IsEqual<Left, Right> = [Left] extends [Right] ? ([Right] extends [Left] ? true : false) : false;
export type DefaultRedirectRouteContractAssertion = Assert<
  IsEqual<`${DefaultRedirectRoute}`, SharedDefaultRedirectRoute>
>;

registerEnumType(DefaultRedirectRoute, { name: 'DefaultRedirectRoute' });

@ObjectType()
export class CurrentUserProfileContext {
  @Field(() => String, { nullable: true })
  sub?: string;

  @Field(() => String, { nullable: true })
  email?: string;

  @Field(() => String, { nullable: true })
  preferredUsername?: string;

  @Field(() => AuthenticatedUserObject)
  authenticatedUser!: AuthenticatedUserObject;

  @Field(() => User, { nullable: true })
  user?: User;

  @Field(() => Person, { nullable: true })
  person?: Person;
}

@ObjectType()
export class CurrentUserEventAttendance {
  @Field(() => String)
  eventId!: string;

  @Field(() => PublicEvent)
  event!: PublicEvent;

  @Field(() => Date)
  attendedAt!: Date;

  @Field(() => Date)
  createdAt!: Date;
}

@ObjectType()
export class CurrentUserPendingOnlineAttendanceEvent {
  @Field(() => String)
  eventId!: string;

  @Field(() => PublicEvent)
  event!: PublicEvent;
}

@ObjectType()
export class CurrentUserAttendanceCollectionEvent {
  @Field(() => String, { nullable: true })
  collectorInformation?: string | null;

  @Field(() => String)
  eventId!: string;

  @Field(() => PublicEvent)
  event!: PublicEvent;

  @Field(() => String, { nullable: true })
  offlineCollectorCredential?: string;
}

@ObjectType()
export class CurrentUserOrganizerEventInfo {
  @Field(() => String, { nullable: true })
  lecturerInformation?: string | null;

  @Field(() => PublicEvent)
  event!: PublicEvent;

  @Field(() => Int)
  subscriberCount!: number;

  @Field(() => Int)
  attendanceCount!: number;

  @Field(() => String, { nullable: true })
  onlineAttendanceCode?: string;

  @Field(() => Boolean)
  canDownloadSubscriberList!: boolean;
}

@ObjectType()
export class CurrentUserOrganizerInfo {
  @Field(() => String)
  targetType!: string;

  @Field(() => String)
  targetId!: string;

  @Field(() => String)
  title!: string;

  @Field(() => [CurrentUserOrganizerEventInfo])
  events!: CurrentUserOrganizerEventInfo[];
}

@ObjectType()
export class CurrentUserEventSubscription {
  @Field(() => String)
  eventId!: string;

  @Field(() => PublicEvent)
  event!: PublicEvent;

  @Field(() => String, { nullable: true })
  eventGroupSubscriptionId?: string;

  @Field(() => Date)
  createdAt!: Date;

  @Field(() => Boolean)
  imageLicenseAgreementAccepted!: boolean;
}

@ObjectType()
export class CurrentUserEventGroupSubscription {
  @Field(() => String)
  id!: string;

  @Field(() => String)
  eventGroupId!: string;

  @Field(() => PublicEventGroup)
  eventGroup!: PublicEventGroup;

  @Field(() => [PublicEvent])
  events!: PublicEvent[];

  @Field(() => Date)
  createdAt!: Date;

  @Field(() => Boolean)
  imageLicenseAgreementAccepted!: boolean;
}

@ObjectType()
export class CurrentUserSubscriptionFeedSingleEvent {
  @Field(() => String)
  type = 'SINGLE_EVENT' as const;

  @Field(() => String)
  subscriptionId!: string;

  @Field(() => String)
  eventId!: string;

  @Field(() => PublicEvent)
  event!: PublicEvent;

  @Field(() => Date, {
    description: 'Event start date used to sort the subscription feed.',
  })
  date!: Date;

  @Field(() => Date)
  createdAt!: Date;
}

@ObjectType()
export class CurrentUserSubscriptionFeedEventGroup {
  @Field(() => String)
  type = 'EVENT_GROUP' as const;

  @Field(() => String)
  subscriptionId!: string;

  @Field(() => String)
  eventGroupId!: string;

  @Field(() => PublicEventGroup)
  eventGroup!: PublicEventGroup;

  @Field(() => Date, {
    description: 'Earliest subscribed event start date used to sort the subscription feed.',
  })
  date!: Date;

  @Field(() => Date)
  createdAt!: Date;
}

@ObjectType()
export class CurrentUserEventParticipation {
  @Field(() => Boolean)
  isSubscribed!: boolean;

  @Field(() => Boolean, { nullable: true })
  isInterested?: boolean;

  @Field(() => Boolean)
  isLecturer!: boolean;

  @Field(() => Boolean)
  hasIssuedCertificate!: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description: 'Whether the person has a sports role that grants access to manage the tournament.',
  })
  isSportsManager?: boolean;
}

@ObjectType()
export class CurrentUserStandaloneCertificateFolder {
  @Field(() => String)
  id!: string;

  @Field(() => String)
  name!: string;

  @Field(() => String)
  emoji!: string;

  @Field(() => [Certificate])
  certificates!: Certificate[];
}

@ObjectType()
export class CurrentUserSubscriptionFeed {
  @Field(() => [CurrentUserSubscriptionFeedItem])
  items!: CurrentUserSubscriptionFeedItem[];
}

@ObjectType()
export class CurrentUserSubscriptionFeedItem {
  @Field(() => String)
  type!: 'SINGLE_EVENT' | 'EVENT_GROUP';

  @Field(() => String, { nullable: true })
  subscriptionId?: string;

  @Field(() => Date, {
    description: 'Date used to sort the subscription feed.',
  })
  date!: Date;

  @Field(() => Date)
  createdAt!: Date;

  @Field(() => String, { nullable: true })
  eventId?: string;

  @Field(() => PublicEvent, { nullable: true })
  event?: PublicEvent;

  @Field(() => String, { nullable: true })
  eventGroupId?: string;

  @Field(() => PublicEventGroup, { nullable: true })
  eventGroup?: PublicEventGroup;

  @Field(() => CurrentUserEventParticipation)
  participation!: CurrentUserEventParticipation;
}

@ObjectType()
export class SubscribedSingleEventItem {
  @Field(() => String)
  id!: string;

  @Field(() => String)
  type = 'single' as const;

  @Field(() => PublicEvent)
  event!: PublicEvent;

  @Field(() => Date)
  startDate!: Date;
}

@ObjectType()
export class SubscribedEventGroupItem {
  @Field(() => String)
  id!: string;

  @Field(() => String)
  type = 'group' as const;

  @Field(() => PublicEventGroup)
  eventGroup!: PublicEventGroup;

  @Field(() => [PublicEvent])
  events!: PublicEvent[];

  @Field(() => Date, {
    description: 'Earliest start date of events in the group',
  })
  startDate!: Date;
}

@ObjectType()
export class CurrentUserMajorEventSubscription {
  @Field(() => [ScheduleSession], { nullable: true })
  canceledEvents?: ScheduleSession[];

  @Field(() => String)
  id!: string;

  @Field(() => String)
  majorEventId!: string;

  @Field(() => PublicMajorEvent)
  majorEvent!: PublicMajorEvent;

  @Field(() => String)
  subscriptionStatus!: string;

  @Field(() => Int, { nullable: true })
  amountPaid?: number;

  @Field(() => Date, { nullable: true })
  paymentDate?: Date;

  @Field(() => String, { nullable: true })
  paymentTier?: string;

  @Field(() => [PublicEvent])
  selectedEvents!: PublicEvent[];

  @Field(() => [PublicEvent])
  notSubscribedEvents!: PublicEvent[];

  @Field(() => Boolean)
  imageLicenseAgreementAccepted!: boolean;
}

@ObjectType()
export class CurrentUserMajorEventFeedItem {
  @Field(() => String)
  id!: string;

  @Field(() => String)
  majorEventId!: string;

  @Field(() => PublicMajorEvent)
  majorEvent!: PublicMajorEvent;

  @Field(() => String, { nullable: true })
  subscriptionStatus?: string;

  @Field(() => Int, { nullable: true })
  amountPaid?: number;

  @Field(() => Date, { nullable: true })
  paymentDate?: Date;

  @Field(() => String, { nullable: true })
  paymentTier?: string;

  @Field(() => [PublicEvent])
  selectedEvents!: PublicEvent[];

  @Field(() => [PublicEvent])
  notSubscribedEvents!: PublicEvent[];

  @Field(() => [CurrentUserSportsRepresentativeTeam])
  sportsRepresentativeTeams!: CurrentUserSportsRepresentativeTeam[];

  @Field(() => CurrentUserEventParticipation)
  participation!: CurrentUserEventParticipation;
}

@ObjectType()
export class CurrentUserSportsRepresentativeTeam {
  @Field(() => String)
  id!: string;

  @Field(() => String)
  name!: string;
}

@InputType()
export class UpsertCurrentUserMajorEventSubscriptionInput {
  @Field(() => String, { nullable: true })
  fromEventId?: string;

  @Field(() => String, { nullable: true })
  reviewRevision?: string;

  @Field(() => Boolean, { nullable: true })
  confirmRankedSwap?: boolean;

  @Field(() => String)
  majorEventId!: string;

  @Field(() => [String])
  selectedEventIds!: string[];

  @Field(() => Int, { nullable: true })
  amountPaid?: number | null;

  @Field(() => String, { nullable: true })
  paymentTier?: string | null;

  @Field(() => Int, { nullable: true })
  desiredCourses?: number | null;

  @Field(() => Int, { nullable: true })
  desiredLectures?: number | null;

  @Field(() => Int, { nullable: true })
  desiredUncategorized?: number | null;

  @Field(() => [SubmitEventFormResponseInput], { nullable: true })
  formResponses?: SubmitEventFormResponseInput[] | null;

  @Field(() => Boolean, { nullable: true })
  imageLicenseAgreementAccepted?: boolean | null;
}

@InputType()
export class ConfirmCurrentUserOnlineAttendanceInput {
  @Field(() => String)
  eventId!: string;

  @Field(() => String)
  code!: string;
}
