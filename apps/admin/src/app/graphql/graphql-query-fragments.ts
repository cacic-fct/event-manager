export const EVENT_LIST_FIELDS = `
  id
  isSportsMatch
  name
  startDate
  endDate
  emoji
  type
  majorEventId
  eventGroupId
  audience
  audienceCourseCodes
  shouldIssueCertificate
  shouldIssueCertificateForNonPayingAttendees
  shouldIssueCertificateForNonSubscribedAttendees
  interestEnabled
  attendanceEligibility
  publicationState
  scheduledPublishAt
  publishedAt
  unpublishedAt
  createdAt
  majorEvent {
    id
    name
    audience
    audienceCourseCodes
    attendanceEligibility
  }
  eventGroup {
    id
    name
  }
`;

export const EVENT_DETAIL_FIELDS = `
  id
  canceledAt
  isSportsMatch
  name
  creditMinutes
  startDate
  endDate
  emoji
  type
  description
  shortDescription
  latitude
  longitude
  locationDescription
  locationName
  locationInternalNotes
  isVirtual
  majorEventId
  eventGroupId
  audience
  audienceCourseCodes
  audienceInvitations {
    personId
    person {
      id
      name
      email
    }
  }
  allowSubscription
  interestEnabled
  attendanceEligibility
  requiresImageLicenseAgreement
  subscriptionStartDate
  subscriptionEndDate
  slots
  autoSubscribe
  shouldIssueCertificate
  shouldIssueCertificateForNonPayingAttendees
  shouldIssueCertificateForNonSubscribedAttendees
  regularAttendancePriceTierIds
  shouldCollectAttendance
  shouldAllowOralAttendance
  isOnlineAttendanceAllowed
  shouldProvideSubscriberListToLecturer
  onlineAttendanceCode
  onlineAttendanceStartDate
  onlineAttendanceEndDate
  isPubliclyListed
  displayLecturerProfile
  publicationState
  scheduledPublishAt
  publishedAt
  unpublishedAt
  youtubeCode
  twitchChannel
  buttonText
  buttonLink
  deletedAt
  createdAt
  createdById
  updatedAt
  updatedById
  majorEvent {
    id
    name
    startDate
    endDate
    audience
    audienceCourseCodes
    attendanceEligibility
  }
  eventGroup {
    id
    name
    emoji
    majorEventId
    audience
    audienceCourseCodes
    audienceInvitations {
      personId
      person {
        id
        name
        email
      }
    }
    interestEnabled
    attendanceEligibility
    requiresImageLicenseAgreement
    shouldIssueCertificate
    shouldIssueCertificateForNonPayingAttendees
    shouldIssueCertificateForNonSubscribedAttendees
    shouldIssueCertificateForEachEvent
    shouldIssuePartialCertificate
    deletedAt
    createdAt
    createdById
    updatedAt
    updatedById
  }
`;

export const EVENT_DRAFT_FIELDS = `
  id
  sourceEventId
  name
  payloadJson
  createdById
  createdByName
  createdByEmail
  updatedById
  updatedByName
  updatedByEmail
  createdAt
  updatedAt
  expiresAt
`;

export const EVENT_CERTIFICATE_TARGET_FIELDS = `
  id
  name
  startDate
  endDate
  emoji
  type
  majorEventId
  eventGroupId
  eventGroup {
    majorEventId
  }
  createdAt
`;

export const MAJOR_EVENT_LIST_FIELDS = `
  id
  name
  emoji
  audience
  audienceCourseCodes
  startDate
  endDate
  subscriptionStartDate
  subscriptionEndDate
  interestEnabled
  attendanceEligibility
  isPaymentRequired
  sportsTournament {
    id
  }
  publicationState
  scheduledPublishAt
  publishedAt
  unpublishedAt
  createdAt
  majorEventPrices {
    id
    type
    tiers {
      id
      name
      value
      includesEventRegistration
      includesSportsRegistration
      restrictEventSelection
      allowedEventIds
      customizeSubscriptionLimits
      maxCoursesPerAttendee
      maxLecturesPerAttendee
      maxUncategorizedPerAttendee
    }
  }
`;

export const MAJOR_EVENT_DETAIL_FIELDS = `
  id
  name
  emoji
  audience
  audienceCourseCodes
  audienceInvitations {
    personId
    person {
      id
      name
      email
    }
  }
  startDate
  endDate
  description
  subscriptionStartDate
  subscriptionEndDate
  interestEnabled
  attendanceEligibility
  requiresImageLicenseAgreement
  maxCoursesPerAttendee
  maxLecturesPerAttendee
  maxUncategorizedPerAttendee
  rankedSubscriptionEnabled
  buttonText
  buttonLink
  contactInfo
  contactType
  isPaymentRequired
  shouldIssueCertificateForNonPayingAttendees
  shouldIssueCertificateForNonSubscribedAttendees
  additionalPaymentInfo
  sportsTournament {
    id
  }
  publicationState
  scheduledPublishAt
  publishedAt
  unpublishedAt
  paymentInfo {
    id
    bankName
    agency
    account
    holder
    document
    pixKey
    pixCity
    majorEventId
  }
  majorEventPrices {
    id
    type
    tiers {
      id
      name
      value
      includesEventRegistration
      includesSportsRegistration
      restrictEventSelection
      allowedEventIds
      customizeSubscriptionLimits
      maxCoursesPerAttendee
      maxLecturesPerAttendee
      maxUncategorizedPerAttendee
    }
  }
  deletedAt
  createdAt
  createdById
  updatedAt
  updatedById
`;

export const MAJOR_EVENT_CERTIFICATE_TARGET_FIELDS = `
  id
  name
  emoji
  startDate
  endDate
  createdAt
`;

export const EVENT_GROUP_FIELDS = `
  id
  majorEventId
  isSportsCategory
  name
  emoji
  audience
  audienceCourseCodes
  audienceInvitations {
    personId
    person {
      id
      name
      email
    }
  }
  interestEnabled
  attendanceEligibility
  requiresImageLicenseAgreement
  shouldIssueCertificate
  shouldIssueCertificateForNonPayingAttendees
  shouldIssueCertificateForNonSubscribedAttendees
  shouldIssueCertificateForEachEvent
  shouldIssuePartialCertificate
  deletedAt
  createdAt
  createdById
  updatedAt
  updatedById
`;

export const EVENT_GROUP_CERTIFICATE_TARGET_FIELDS = `
  id
  name
  emoji
  majorEventId
  shouldIssueCertificate
  shouldIssueCertificateForEachEvent
  shouldIssuePartialCertificate
  createdAt
`;

export const PLACE_PRESET_FIELDS = `
  id
  name
  latitude
  longitude
  locationDescription
  internalNotes
`;

export const PERSON_SEARCH_FIELDS = `
  id
  name
  email
  phone
  identityDocument
  academicId
  userId
  user {
    unespRole
  }
`;

export const PERSON_EXPORT_FIELDS = `
  id
  name
  email
  phone
  identityDocument
  academicId
  user {
    role
    unespRole
  }
`;

export const MAJOR_EVENT_USER_ATTENDANCE_FIELDS = `
  majorEventId
  subscriptionId
  personId
  subscriptionStatus
  amountPaid
  paymentDate
  paymentTier
  person {
    ${PERSON_EXPORT_FIELDS}
  }
  attendances {
    eventId
    eventName
    eventEmoji
    eventStartDate
    attended
    attendedAt
    category
    currentAssessment
  }
`;

export const EVENT_ATTENDANCE_WRITE_FIELDS = `
  eventId
  personId
  attendedAt
  category
  currentAssessment
  status
  createdByMethod
`;

export const EVENT_ATTENDANCE_SCANNER_FEED_FIELDS = `
  personId
  eventId
  fullName
  identityDocument
  unespRole
  subscriptionStatus
  attendedAt
  status
  createdByMethod
  collectedByFirstName
  committedByFirstName
`;

export const OFFLINE_EVENT_ATTENDANCE_APPROVAL_FIELDS = `
  id
  eventId
  personId
  status
  resolutionIssue
  committedAt
  committedById
  committedByFullName
`;

export const OFFLINE_EVENT_ATTENDANCE_REJECTION_FIELDS = `
  id
  eventId
  status
  resolutionIssue
  rejectedAt
  rejectedById
  rejectedByFullName
  rejectionReason
`;

export const OFFLINE_EVENT_ATTENDANCE_SUBMISSION_FIELDS = `
  id
  clientId
  eventId
  personId
  status
  createdByMethod
  scannerCode
  manualValue
  collectedAt
  authorUserId
  authorName
  authorEmail
  submittedById
  submittedByFullName
  submittedAt
  stagedReason
  resolutionError
  resolutionIssue
  collectedLatitude
  collectedLongitude
  collectedAccuracyMeters
  event {
    id
    name
    emoji
    startDate
  }
  person {
    ${PERSON_EXPORT_FIELDS}
  }
`;

export const DASHBOARD_INCONSISTENCY_FIELDS = `
  type
  action
  targetId
  severity
  title
  description
  eventId
  relatedEventId
  personId
`;

export const PERSON_MERGE_FIELDS = `
  id
  name
  email
  identityDocument
  academicId
  userId
  externalRef
`;

export const PERSON_DETAIL_FIELDS = `
  id
  name
  email
  secondaryEmails
  materialEditingBlocked
  phone
  identityDocument
  academicId
  userId
  mergedIntoId
  externalRef
  deletedAt
  createdAt
  createdById
  updatedAt
  updatedById
  user {
    id
    name
    email
    role
    unespRole
  }
  lecturerProfile {
    id
    personId
    displayName
    biography
    selfEditingBlocked
  publishGoogleUserPicture
    googleUserPicture
    email
    whatsapp
    linkedin
    createdAt
    createdById
    updatedAt
    updatedById
  }
`;

export const CERTIFICATE_TEMPLATE_FIELDS = `
  id
  name
  description
  isActive
  certificateFieldsJson
  createdAt
  createdById
  updatedAt
  updatedById
  deletedAt
`;

export const CERTIFICATE_FOLDER_FIELDS = `
  id
  name
  emoji
  createdAt
  createdById
  updatedAt
  updatedById
  deletedAt
`;

export const CERTIFICATE_CONFIG_FIELDS = `
  id
  name
  scope
  majorEventId
  eventGroupId
  eventId
  folderId
  certificateTemplateId
  certificateText
  shouldAutofillSecondPage
  secondPageText
  isActive
  issuedTo
  attendeeEligibility
  certificateTypeLabel
  paymentTiers
  certificateFieldsJson
  createdAt
  deletedAt
  majorEvent {
    id
    name
    emoji
    startDate
    endDate
    createdAt
  }
  eventGroup {
    id
    name
    emoji
    createdAt
  }
  event {
    id
    name
    emoji
    startDate
    endDate
    createdAt
  }
  folder {
    ${CERTIFICATE_FOLDER_FIELDS}
  }
  certificateTemplate {
    id
    name
  }
`;

export const CERTIFICATE_FIELDS = `
  revokedAt
  id
  personId
  configId
  issuedAt
  certificateTemplateId
  person {
    id
    name
  }
  config {
    id
    name
    scope
    createdAt
    majorEvent {
      id
      endDate
      createdAt
    }
    eventGroup {
      id
      createdAt
    }
    event {
      id
      endDate
      createdAt
    }
    folder {
      ${CERTIFICATE_FOLDER_FIELDS}
    }
  }
  certificateTemplate {
    id
    name
  }
`;

export const CERTIFICATE_DOWNLOAD_FIELDS = `
  fileName
  mimeType
  contentBase64
`;
