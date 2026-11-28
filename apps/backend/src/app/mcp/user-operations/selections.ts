import {
  PUBLIC_CERTIFICATE_VALIDATION_FIELDS,
  CERTIFICATE_DOWNLOAD_FIELDS,
  PUBLIC_EVENT_SUBSCRIPTION_SUMMARY_FIELDS,
  PUBLIC_MAJOR_EVENT_CARD_FIELDS,
  PUBLIC_MAJOR_EVENT_INFO_FIELDS,
  PUBLIC_EVENT_WEATHER_FIELDS,
} from '@cacic-fct/event-manager-public-contracts';

// Server-owned projections follow the public app. Never accept client-supplied selections.
const PUBLIC_CERTIFICATE_VERIFICATION_FIELDS = `
  revokedAt
    previewToken
    certificate {
      id
      issuedAt
      personName
      maskedIdentityDocument
      scope
      certificateName
      issuedTo
      certificateTypeLabel
      certificateText
      shouldAutofillSecondPage
      secondPageText
      targetName
      targetEmoji
      totalCreditMinutes
      sections {
        title
        type
        creditMinutes
        events {
          name
          id
          emoji
          startDate
          endDate
          creditMinutes
        }
      }
    }
`;

const CURRENT_USER_EVENT_ATTENDANCE_FIELDS = `
  eventId
    attendedAt
    event {
      id
      name
      creditMinutes
      startDate
      endDate
      emoji
      type
      description
      shortDescription
      locationLabel
      locationName
      locationDescription
      isVirtual
      majorEventId
      eventGroupId
      subscriptionStartDate
      subscriptionEndDate
      slots
      shouldIssueCertificate
      shouldCollectAttendance
      shouldAllowOralAttendance
      isOnlineAttendanceAllowed
      onlineAttendanceStartDate
      onlineAttendanceEndDate
      youtubeCode
      twitchChannel
      buttonText
      buttonLink
      majorEvent {
        interestEnabled
        attendanceEligibility
        id
        name
        emoji
        startDate
        endDate
        description
        subscriptionStartDate
        subscriptionEndDate
        maxCoursesPerAttendee
        maxLecturesPerAttendee
        buttonText
        buttonLink
        contactInfo
        contactType
        isPaymentRequired
        additionalPaymentInfo
        shouldIssueCertificate
        sportsTournament {
          id
        }
        requiresImageLicenseAgreement
      }
      eventGroup {
        majorEventId
        interestEnabled
        attendanceEligibility
        id
        name
        emoji
        requiresImageLicenseAgreement
        shouldIssueCertificateForEachEvent
        shouldIssuePartialCertificate
        shouldIssueCertificate
      }
      sportsMatch {
        id
        categoryId
        category {
          tournamentId
        }
      }
      lecturers {
        id
        displayName
        biography
        publishGoogleUserPicture
        googleUserPicture
        email
        whatsapp
        linkedin
      }
    }
`;

const CURRENT_USER_ORGANIZER_INFO_FIELDS = `
  targetType
    targetId
    title
    events {
      lecturerInformation
      subscriberCount
      attendanceCount
      onlineAttendanceCode
      canDownloadSubscriberList
      event {
        id
        name
        creditMinutes
        startDate
        endDate
        emoji
        type
        description
        shortDescription
        locationLabel
        locationName
        locationDescription
        isVirtual
        majorEventId
        eventGroupId
        subscriptionStartDate
        subscriptionEndDate
        slots
        shouldIssueCertificate
        shouldCollectAttendance
        shouldAllowOralAttendance
        isOnlineAttendanceAllowed
        onlineAttendanceStartDate
        onlineAttendanceEndDate
        youtubeCode
        twitchChannel
        buttonText
        buttonLink
        majorEvent {
          interestEnabled
          attendanceEligibility
          id
          name
          emoji
          startDate
          endDate
          description
          subscriptionStartDate
          subscriptionEndDate
          maxCoursesPerAttendee
          maxLecturesPerAttendee
          buttonText
          buttonLink
          contactInfo
          contactType
          isPaymentRequired
          additionalPaymentInfo
          shouldIssueCertificate
          sportsTournament {
            id
          }
          requiresImageLicenseAgreement
        }
        eventGroup {
          majorEventId
          interestEnabled
          attendanceEligibility
          id
          name
          emoji
          requiresImageLicenseAgreement
          shouldIssueCertificateForEachEvent
          shouldIssuePartialCertificate
          shouldIssueCertificate
        }
        sportsMatch {
          id
          categoryId
          category {
            tournamentId
          }
        }
        lecturers {
          id
          displayName
          biography
          publishGoogleUserPicture
          googleUserPicture
          email
          whatsapp
          linkedin
        }
      }
    }
`;

const CURRENT_USER_STANDALONE_EVENT_SUBSCRIPTIONS_FIELDS = `
  id name creditMinutes startDate endDate emoji type description shortDescription locationLabel locationName locationDescription isVirtual majorEventId eventGroupId subscriptionStartDate subscriptionEndDate slots shouldIssueCertificate shouldCollectAttendance shouldAllowOralAttendance isOnlineAttendanceAllowed onlineAttendanceStartDate onlineAttendanceEndDate youtubeCode twitchChannel buttonText buttonLink majorEvent { interestEnabled attendanceEligibility id name emoji startDate endDate description subscriptionStartDate subscriptionEndDate maxCoursesPerAttendee maxLecturesPerAttendee buttonText buttonLink contactInfo contactType isPaymentRequired additionalPaymentInfo shouldIssueCertificate sportsTournament { id } requiresImageLicenseAgreement } eventGroup { majorEventId interestEnabled attendanceEligibility id name emoji requiresImageLicenseAgreement shouldIssueCertificateForEachEvent shouldIssuePartialCertificate shouldIssueCertificate } sportsMatch { id categoryId category { tournamentId } } lecturers { id displayName biography publishGoogleUserPicture googleUserPicture email whatsapp linkedin }
`;

const CURRENT_USER_EVENT_SUBSCRIPTION_FIELDS = `
  eventId
    eventGroupSubscriptionId
    createdAt
    event {
      id
      name
      creditMinutes
      startDate
      endDate
      emoji
      type
      description
      shortDescription
      locationLabel
      locationName
      locationDescription
      isVirtual
      majorEventId
      eventGroupId
      subscriptionStartDate
      subscriptionEndDate
      slots
      shouldIssueCertificate
      shouldCollectAttendance
      shouldAllowOralAttendance
      isOnlineAttendanceAllowed
      onlineAttendanceStartDate
      onlineAttendanceEndDate
      youtubeCode
      twitchChannel
      buttonText
      buttonLink
      majorEvent {
        interestEnabled
        attendanceEligibility
        id
        name
        emoji
        startDate
        endDate
        description
        subscriptionStartDate
        subscriptionEndDate
        maxCoursesPerAttendee
        maxLecturesPerAttendee
        buttonText
        buttonLink
        contactInfo
        contactType
        isPaymentRequired
        additionalPaymentInfo
        shouldIssueCertificate
        sportsTournament {
          id
        }
        requiresImageLicenseAgreement
      }
      eventGroup {
        majorEventId
        interestEnabled
        attendanceEligibility
        id
        name
        emoji
        requiresImageLicenseAgreement
        shouldIssueCertificateForEachEvent
        shouldIssuePartialCertificate
        shouldIssueCertificate
      }
      sportsMatch {
        id
        categoryId
        category {
          tournamentId
        }
      }
      lecturers {
        id
        displayName
        biography
        publishGoogleUserPicture
        googleUserPicture
        email
        whatsapp
        linkedin
      }
    }
`;

const CURRENT_USER_EVENT_GROUP_SUBSCRIPTIONS_FIELDS = `
  id eventGroupId createdAt eventGroup { majorEventId interestEnabled attendanceEligibility id name emoji requiresImageLicenseAgreement shouldIssueCertificateForEachEvent shouldIssuePartialCertificate shouldIssueCertificate } events { id name creditMinutes startDate endDate emoji type description shortDescription locationLabel locationName locationDescription isVirtual majorEventId eventGroupId subscriptionStartDate subscriptionEndDate slots shouldIssueCertificate shouldCollectAttendance shouldAllowOralAttendance isOnlineAttendanceAllowed onlineAttendanceStartDate onlineAttendanceEndDate youtubeCode twitchChannel buttonText buttonLink majorEvent { interestEnabled attendanceEligibility id name emoji startDate endDate description subscriptionStartDate subscriptionEndDate maxCoursesPerAttendee maxLecturesPerAttendee buttonText buttonLink contactInfo contactType isPaymentRequired additionalPaymentInfo shouldIssueCertificate sportsTournament { id } requiresImageLicenseAgreement } eventGroup { majorEventId interestEnabled attendanceEligibility id name emoji requiresImageLicenseAgreement shouldIssueCertificateForEachEvent shouldIssuePartialCertificate shouldIssueCertificate } sportsMatch { id categoryId category { tournamentId } } lecturers { id displayName biography publishGoogleUserPicture googleUserPicture email whatsapp linkedin } }
`;

const CURRENT_USER_MAJOR_EVENT_FEED_FIELDS = `
  id
    majorEventId
    subscriptionStatus
    amountPaid
    paymentDate
    paymentTier
    sportsRepresentativeTeams {
      id
      name
    }
    majorEvent {
      interestEnabled
      attendanceEligibility
      id
      name
      emoji
      startDate
      endDate
      description
      subscriptionStartDate
      subscriptionEndDate
      maxCoursesPerAttendee
      maxLecturesPerAttendee
      buttonText
      buttonLink
      contactInfo
      contactType
      isPaymentRequired
      additionalPaymentInfo
      shouldIssueCertificate
      sportsTournament {
        id
      }
      requiresImageLicenseAgreement
    }
    participation {
      isSubscribed
      isInterested
      isLecturer
      hasIssuedCertificate
      isSportsManager
    }
`;

const CURRENT_USER_MAJOR_EVENT_SUBSCRIPTION_FIELDS = `
  id
    majorEventId
    subscriptionStatus
    amountPaid
    paymentDate
    paymentTier
    imageLicenseAgreementAccepted
    majorEvent {
      interestEnabled
      attendanceEligibility
      id
      name
      emoji
      startDate
      endDate
      description
      subscriptionStartDate
      subscriptionEndDate
      maxCoursesPerAttendee
      maxLecturesPerAttendee
      maxUncategorizedPerAttendee
      rankedSubscriptionEnabled
      requiresImageLicenseAgreement
      isPaymentRequired
      additionalPaymentInfo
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
      sportsTournament {
        id
        selfSubscriptionEnabled
        registrationOpen
      }
    }
    selectedEvents {
      id
      name
      startDate
      endDate
      emoji
      type
      shortDescription
      locationLabel
      locationName
      locationDescription
      isVirtual
      eventGroupId
      autoSubscribe
      eventGroup {
        id
        name
        requiresImageLicenseAgreement
      }
    }
`;

const CURRENT_USER_MY_DAY_FIELDS = `
  generatedAt
    selectedDate
    minimumDate
    hasContent
    currentEvent {
      id
      name
      emoji
      startDate
      endDate
      locationDescription
      roles {
        kind
        label
      }
      attendanceAction {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
      sportsActions {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
      infoAction {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
      mapAction {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
    }
    nextEvent {
      id
      name
      emoji
      startDate
      endDate
      locationDescription
      roles {
        kind
        label
      }
      attendanceAction {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
      sportsActions {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
      infoAction {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
      mapAction {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
    }
    laterEvents {
      id
      name
      emoji
      startDate
      endDate
      locationDescription
      roles {
        kind
        label
      }
      attendanceAction {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
      sportsActions {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
      infoAction {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
      mapAction {
        kind
        label
        materialIcon
        route
        offlineCapable
      }
    }
    attention {
      id
      kind
      title
      description
      materialIcon
      route
      priority
      offlineCapable
    }
    weather {
      id
      kind
      title
      advice
      materialIcon
      eventId
      eventName
      forecastTime
      temperature
      uvIndex
      route
    }
`;

const CURRENT_USER_SUBSCRIPTION_FEED_FIELDS = `
  items {
      type
      subscriptionId
      date
      eventId
      event {
        id
        name
        startDate
        endDate
        emoji
        type
        majorEventId
        eventGroupId
        eventGroup {
          id
          name
          emoji
        }
      }
      eventGroupId
      eventGroup {
        id
        name
        emoji
      }
      participation {
        isSubscribed
        isInterested
        isLecturer
        hasIssuedCertificate
      }
    }
`;

const CURRENT_USER_EVENT_FORMS_FIELDS = `
  id
    name
    description
    descriptionImages {
      id
      url
      width
      height
      altText
      caption
    }
    elementsJson
    sigilo
    responseMode
    resultsPublic
    resultsLive
    allowResponseEdits
    publicationState
    links {
      id
      formId
      targetType
      eventId
      majorEventId
      priceTierIds
      target {
        type
        id
        name
        emoji
      }
      audiences
      insertInSubscriptionFlow
      requiredInSubscriptionFlow
      displayOrder
      availableFrom
      availableUntil
      notifyOnPublish
      allowLecturerManualPublish
      lastNotifiedAt
      responseCount
      createdAt
      updatedAt
    }
    responseCount
    createdAt
    updatedAt
`;

const CURRENT_USER_EVENT_FORM_RESULTS_FIELDS = `
  responseCount
    anonymous
    answersReleased
    summaryJson
    form {
      id
      name
      description
      descriptionImages {
        id
        url
        width
        height
        altText
        caption
      }
      elementsJson
      sigilo
      responseMode
      resultsPublic
      resultsLive
      allowResponseEdits
      publicationState
      links {
        id
        formId
        targetType
        eventId
        majorEventId
        priceTierIds
        target {
          type
          id
          name
          emoji
        }
        audiences
        insertInSubscriptionFlow
        requiredInSubscriptionFlow
        displayOrder
        availableFrom
        availableUntil
        notifyOnPublish
        allowLecturerManualPublish
        lastNotifiedAt
        responseCount
        createdAt
        updatedAt
      }
      responseCount
      createdAt
      updatedAt
    }
    responses {
      id
      formId
      linkId
      targetType
      eventId
      majorEventId
      personId
      respondentName
      respondentEmail
      answersJson
      source
      submittedAt
      updatedAt
    }
`;

const PUBLIC_PRIZE_DRAWS_FIELDS = `
  id
    title
    description
    target {
      type
      id
      name
    }
    includePresent
    includeSubscribers
    includeManualEntries
    chanceMode
    spinLimit
    removeWinnerAfterDraw
    frozenAt
    revision
    spins {
      id
      sequence
      description
      speed
      countdownSeconds
      chanceMode
      removeWinnerAfterDraw
      winnerDisplayName
      winnerWeight
      entrantCount
      totalWeight
      duplicateEntryCount
      weightBreakdown {
        weight
        peopleCount
      }
      eligibilityFrozenAt
      drawnAt
    }
    createdAt
    updatedAt
`;

const PUBLIC_EVENTS_FIELDS = `
  interestEnabled
    attendanceEligibility
    id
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
    locationLabel
    locationName
    locationDescription
    isVirtual
    majorEventId
    eventGroupId
    allowSubscription
    requiresImageLicenseAgreement
    subscriptionStartDate
    subscriptionEndDate
    slots
    shouldIssueCertificate
    shouldCollectAttendance
    shouldAllowOralAttendance
    isOnlineAttendanceAllowed
    onlineAttendanceStartDate
    onlineAttendanceEndDate
    isPubliclyListed
    youtubeCode
    twitchChannel
    buttonText
    buttonLink
    majorEvent {
      interestEnabled
      attendanceEligibility
      id
      name
      subscriptionStartDate
      subscriptionEndDate
      requiresImageLicenseAgreement
    }
    eventGroup {
      majorEventId
      interestEnabled
      attendanceEligibility
      id
      name
      emoji
      requiresImageLicenseAgreement
      shouldIssueCertificateForEachEvent
      shouldIssuePartialCertificate
      shouldIssueCertificate
    }
    sportsMatch {
      id
      categoryId
      category {
        tournamentId
      }
    }
    lecturers {
      id
      displayName
      biography
      publishGoogleUserPicture
      googleUserPicture
      email
      whatsapp
      linkedin
    }
`;

const PUBLIC_CALENDAR_EVENTS_FIELDS = `
  id
    name
    startDate
    endDate
    emoji
    type
    shortDescription
    locationLabel
    locationName
    locationDescription
    isVirtual
    majorEvent {
      id
      name
    }
    eventGroup {
      id
      name
    }
    sportsMatch {
      id
      categoryId
      category {
        tournamentId
      }
    }
`;

const PUBLIC_MAJOR_EVENT_SUBSCRIPTION_PAGE_FIELDS = `
  majorEvent {
      interestEnabled
      attendanceEligibility
      id
      name
      emoji
      startDate
      endDate
      description
      subscriptionStartDate
      subscriptionEndDate
      maxCoursesPerAttendee
      maxLecturesPerAttendee
      maxUncategorizedPerAttendee
      rankedSubscriptionEnabled
      requiresImageLicenseAgreement
      isPaymentRequired
      additionalPaymentInfo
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
      sportsTournament {
        id
        selfSubscriptionEnabled
        registrationOpen
      }
    }
    events {
      id
      name
      startDate
      endDate
      emoji
      type
      shortDescription
      locationLabel
      locationName
      locationDescription
      isVirtual
      eventGroupId
      autoSubscribe
      eventGroup {
        id
        name
        requiresImageLicenseAgreement
      }
    }
    subscriptionSummaries {
      eventId
      hasAvailableSlots
      availableSlots
      projectedQueuePosition
    }
`;

const PUBLIC_SPORTS_TOURNAMENT_DETAIL_FIELDS = `
  id
    majorEventId
    name
    emoji
    description
    startDate
    endDate
    selfSubscriptionEnabled
    requiresImageLicenseAgreement
    isPaymentRequired
    paymentTiers {
      id
      name
      value
    }
    teams {
      id
      name
      institution
      logoUrl
    }
    overallScores {
      team {
        id
        name
        institution
        logoUrl
      }
      points
    }
    matches {
      id
      eventId
      categoryId
      stageId
      homeTeam {
        id
        name
        institution
        logoUrl
      }
      awayTeam {
        id
        name
        institution
        logoUrl
      }
      state
      scoreboard {
        homeScore
        awayScore
        activePeriod
        periods {
          number
          label
          homeScore
          awayScore
          completed
        }
      }
      winner {
        id
        name
        institution
        logoUrl
      }
      loser {
        id
        name
        institution
        logoUrl
      }
      lossReason
      lossReasonDetail
      drawWillReschedule
      timerStartedAt
      timerStartedAtUnixMs
      timerPausedAt
      timerPausedAtUnixMs
      elapsedBeforePauseMs
      periodTimers {
        periodNumber
        startedAtUnixMs
        pausedAtUnixMs
        elapsedBeforePauseMs
        scheduledStartOffsetMs
        capMs
        allowOvertime
      }
      overallTimerEnabled
      periodTimerEnabled
      timerPeriodDurationMs
      timerPeriodStartOffsetsMs
      timerAllowOvertime
      roundNumber
      bracketPosition
      groupKey
      livestreamProvider
      livestreamUrl
      schedule {
        startDate
        endDate
        locationDescription
        latitude
        longitude
        venueName
        courtLabel
      }
      rosters {
        team {
          id
          name
          institution
          logoUrl
        }
        entries {
          name
          role
          athleteIdentifierMode
          gameNickname
          gameAccountName
          gameAccountUrl
        }
      }
      officials {
        name
        role
      }
    }
    categories {
      id
      name
      emoji
      sport
      customSportName
      division
      format
      rulesText
      standings {
        team {
          id
          name
          institution
          logoUrl
        }
        played
        wins
        draws
        losses
        scoreFor
        scoreAgainst
        points
        rank
      }
      placements {
        team {
          id
          name
          institution
          logoUrl
        }
        placement
        pointsAwarded
      }
      brackets {
        id
        name
        type
        displayOrder
        matches {
          id
          eventId
          categoryId
          stageId
          homeTeam {
            id
            name
            institution
            logoUrl
          }
          awayTeam {
            id
            name
            institution
            logoUrl
          }
          state
          scoreboard {
            homeScore
            awayScore
            activePeriod
            periods {
              number
              label
              homeScore
              awayScore
              completed
            }
          }
          winner {
            id
            name
            institution
            logoUrl
          }
          loser {
            id
            name
            institution
            logoUrl
          }
          lossReason
          lossReasonDetail
          drawWillReschedule
          timerStartedAt
          timerStartedAtUnixMs
          timerPausedAt
          timerPausedAtUnixMs
          elapsedBeforePauseMs
          periodTimers {
            periodNumber
            startedAtUnixMs
            pausedAtUnixMs
            elapsedBeforePauseMs
            scheduledStartOffsetMs
            capMs
            allowOvertime
          }
          overallTimerEnabled
          periodTimerEnabled
          timerPeriodDurationMs
          timerPeriodStartOffsetsMs
          timerAllowOvertime
          roundNumber
          bracketPosition
          groupKey
          livestreamProvider
          livestreamUrl
          schedule {
            startDate
            endDate
            locationDescription
            latitude
            longitude
            venueName
            courtLabel
          }
          rosters {
            team {
              id
              name
              institution
              logoUrl
            }
            entries {
              name
              role
              athleteIdentifierMode
              gameNickname
              gameAccountName
              gameAccountUrl
            }
          }
          officials {
            name
            role
          }
        }
      }
      matches {
        id
        eventId
        categoryId
        stageId
        homeTeam {
          id
          name
          institution
          logoUrl
        }
        awayTeam {
          id
          name
          institution
          logoUrl
        }
        state
        scoreboard {
          homeScore
          awayScore
          activePeriod
          periods {
            number
            label
            homeScore
            awayScore
            completed
          }
        }
        winner {
          id
          name
          institution
          logoUrl
        }
        loser {
          id
          name
          institution
          logoUrl
        }
        lossReason
        lossReasonDetail
        drawWillReschedule
        timerStartedAt
        timerStartedAtUnixMs
        timerPausedAt
        timerPausedAtUnixMs
        elapsedBeforePauseMs
        periodTimers {
          periodNumber
          startedAtUnixMs
          pausedAtUnixMs
          elapsedBeforePauseMs
          scheduledStartOffsetMs
          capMs
          allowOvertime
        }
        overallTimerEnabled
        periodTimerEnabled
        timerPeriodDurationMs
        timerPeriodStartOffsetsMs
        timerAllowOvertime
        roundNumber
        bracketPosition
        groupKey
        livestreamProvider
        livestreamUrl
        schedule {
          startDate
          endDate
          locationDescription
          latitude
          longitude
          venueName
          courtLabel
        }
        rosters {
          team {
            id
            name
            institution
            logoUrl
          }
          entries {
            name
            role
            athleteIdentifierMode
            gameNickname
            gameAccountName
            gameAccountUrl
          }
        }
        officials {
          name
          role
        }
      }
    }
`;

const PUBLIC_SPORTS_MATCH_DETAIL_FIELDS = `
  id
    eventId
    categoryId
    stageId
    homeTeam {
      id
      name
      institution
      logoUrl
    }
    awayTeam {
      id
      name
      institution
      logoUrl
    }
    state
    scoreboard {
      homeScore
      awayScore
      activePeriod
      periods {
        number
        label
        homeScore
        awayScore
        completed
      }
    }
    winner {
      id
      name
      institution
      logoUrl
    }
    loser {
      id
      name
      institution
      logoUrl
    }
    lossReason
    lossReasonDetail
    drawWillReschedule
    timerStartedAt
    timerStartedAtUnixMs
    timerPausedAt
    timerPausedAtUnixMs
    elapsedBeforePauseMs
    periodTimers {
      periodNumber
      startedAtUnixMs
      pausedAtUnixMs
      elapsedBeforePauseMs
      scheduledStartOffsetMs
      capMs
      allowOvertime
    }
    overallTimerEnabled
    periodTimerEnabled
    timerPeriodDurationMs
    timerPeriodStartOffsetsMs
    timerAllowOvertime
    roundNumber
    bracketPosition
    groupKey
    livestreamProvider
    livestreamUrl
    schedule {
      startDate
      endDate
      locationDescription
      latitude
      longitude
      venueName
      courtLabel
    }
    rosters {
      team {
        id
        name
        institution
        logoUrl
      }
      entries {
        name
        role
        athleteIdentifierMode
        gameNickname
        gameAccountName
        gameAccountUrl
      }
    }
    officials {
      name
      role
    }
`;

const CURRENT_USER_SPORTS_TOURNAMENT_DETAIL_FIELDS = `
  tournament {
      id
      majorEventId
      name
      emoji
      description
      startDate
      endDate
      selfSubscriptionEnabled
      requiresImageLicenseAgreement
      isPaymentRequired
      paymentTiers {
        id
        name
        value
      }
      teams {
        id
        name
        institution
        logoUrl
      }
      overallScores {
        team {
          id
          name
          institution
          logoUrl
        }
        points
      }
      matches {
        id
        eventId
        categoryId
        stageId
        homeTeam {
          id
          name
          institution
          logoUrl
        }
        awayTeam {
          id
          name
          institution
          logoUrl
        }
        state
        scoreboard {
          homeScore
          awayScore
          activePeriod
          periods {
            number
            label
            homeScore
            awayScore
            completed
          }
        }
        winner {
          id
          name
          institution
          logoUrl
        }
        loser {
          id
          name
          institution
          logoUrl
        }
        lossReason
        lossReasonDetail
        drawWillReschedule
        timerStartedAt
        timerStartedAtUnixMs
        timerPausedAt
        timerPausedAtUnixMs
        elapsedBeforePauseMs
        periodTimers {
          periodNumber
          startedAtUnixMs
          pausedAtUnixMs
          elapsedBeforePauseMs
          scheduledStartOffsetMs
          capMs
          allowOvertime
        }
        overallTimerEnabled
        periodTimerEnabled
        timerPeriodDurationMs
        timerPeriodStartOffsetsMs
        timerAllowOvertime
        roundNumber
        bracketPosition
        groupKey
        livestreamProvider
        livestreamUrl
        schedule {
          startDate
          endDate
          locationDescription
          latitude
          longitude
          venueName
          courtLabel
        }
        rosters {
          team {
            id
            name
            institution
            logoUrl
          }
          entries {
            name
            role
            athleteIdentifierMode
            gameNickname
            gameAccountName
            gameAccountUrl
          }
        }
        officials {
          name
          role
        }
      }
      categories {
        id
        name
        emoji
        sport
        customSportName
        division
        format
        rulesText
        standings {
          team {
            id
            name
            institution
            logoUrl
          }
          played
          wins
          draws
          losses
          scoreFor
          scoreAgainst
          points
          rank
        }
        placements {
          team {
            id
            name
            institution
            logoUrl
          }
          placement
          pointsAwarded
        }
        brackets {
          id
          name
          type
          displayOrder
          matches {
            id
            eventId
            categoryId
            stageId
            homeTeam {
              id
              name
              institution
              logoUrl
            }
            awayTeam {
              id
              name
              institution
              logoUrl
            }
            state
            scoreboard {
              homeScore
              awayScore
              activePeriod
              periods {
                number
                label
                homeScore
                awayScore
                completed
              }
            }
            winner {
              id
              name
              institution
              logoUrl
            }
            loser {
              id
              name
              institution
              logoUrl
            }
            lossReason
            lossReasonDetail
            drawWillReschedule
            timerStartedAt
            timerStartedAtUnixMs
            timerPausedAt
            timerPausedAtUnixMs
            elapsedBeforePauseMs
            periodTimers {
              periodNumber
              startedAtUnixMs
              pausedAtUnixMs
              elapsedBeforePauseMs
              scheduledStartOffsetMs
              capMs
              allowOvertime
            }
            overallTimerEnabled
            periodTimerEnabled
            timerPeriodDurationMs
            timerPeriodStartOffsetsMs
            timerAllowOvertime
            roundNumber
            bracketPosition
            groupKey
            livestreamProvider
            livestreamUrl
            schedule {
              startDate
              endDate
              locationDescription
              latitude
              longitude
              venueName
              courtLabel
            }
            rosters {
              team {
                id
                name
                institution
                logoUrl
              }
              entries {
                name
                role
                athleteIdentifierMode
                gameNickname
                gameAccountName
                gameAccountUrl
              }
            }
            officials {
              name
              role
            }
          }
        }
        matches {
          id
          eventId
          categoryId
          stageId
          homeTeam {
            id
            name
            institution
            logoUrl
          }
          awayTeam {
            id
            name
            institution
            logoUrl
          }
          state
          scoreboard {
            homeScore
            awayScore
            activePeriod
            periods {
              number
              label
              homeScore
              awayScore
              completed
            }
          }
          winner {
            id
            name
            institution
            logoUrl
          }
          loser {
            id
            name
            institution
            logoUrl
          }
          lossReason
          lossReasonDetail
          drawWillReschedule
          timerStartedAt
          timerStartedAtUnixMs
          timerPausedAt
          timerPausedAtUnixMs
          elapsedBeforePauseMs
          periodTimers {
            periodNumber
            startedAtUnixMs
            pausedAtUnixMs
            elapsedBeforePauseMs
            scheduledStartOffsetMs
            capMs
            allowOvertime
          }
          overallTimerEnabled
          periodTimerEnabled
          timerPeriodDurationMs
          timerPeriodStartOffsetsMs
          timerAllowOvertime
          roundNumber
          bracketPosition
          groupKey
          livestreamProvider
          livestreamUrl
          schedule {
            startDate
            endDate
            locationDescription
            latitude
            longitude
            venueName
            courtLabel
          }
          rosters {
            team {
              id
              name
              institution
              logoUrl
            }
            entries {
              name
              role
              athleteIdentifierMode
              gameNickname
              gameAccountName
              gameAccountUrl
            }
          }
          officials {
            name
            role
          }
        }
      }
    }
    orderedMatches {
      id
      eventId
      categoryId
      stageId
      homeTeam {
        id
        name
        institution
        logoUrl
      }
      awayTeam {
        id
        name
        institution
        logoUrl
      }
      state
      scoreboard {
        homeScore
        awayScore
        activePeriod
        periods {
          number
          label
          homeScore
          awayScore
          completed
        }
      }
      winner {
        id
        name
        institution
        logoUrl
      }
      loser {
        id
        name
        institution
        logoUrl
      }
      lossReason
      lossReasonDetail
      drawWillReschedule
      timerStartedAt
      timerStartedAtUnixMs
      timerPausedAt
      timerPausedAtUnixMs
      elapsedBeforePauseMs
      periodTimers {
        periodNumber
        startedAtUnixMs
        pausedAtUnixMs
        elapsedBeforePauseMs
        scheduledStartOffsetMs
        capMs
        allowOvertime
      }
      overallTimerEnabled
      periodTimerEnabled
      timerPeriodDurationMs
      timerPeriodStartOffsetsMs
      timerAllowOvertime
      roundNumber
      bracketPosition
      groupKey
      livestreamProvider
      livestreamUrl
      schedule {
        startDate
        endDate
        locationDescription
        latitude
        longitude
        venueName
        courtLabel
      }
      rosters {
        team {
          id
          name
          institution
          logoUrl
        }
        entries {
          name
          role
          athleteIdentifierMode
          gameNickname
          gameAccountName
          gameAccountUrl
        }
      }
      officials {
        name
        role
      }
    }
    athleteProfiles {
      registrationMemberId
      categoryId
      categoryName
      categoryEmoji
      athleteIdentifierMode
      joiningInstructions
      gameNickname
      gameAccountName
      gameAccountUrl
    }
`;

const CURRENT_USER_SPORTS_TEAM_WORKSPACE_FIELDS = `
  team {
      id
      name
      institution
      logoUrl
    }
    teamRevision
    queuedChanges {
      id
      type
      status
      requestRevision
      baseRevision
      deltaJson
      reviewMessage
      updatedAt
      identityHints {
        clientKey
        type
        displayHint
      }
    }
    members {
      id
      name
      status
      revision
      categoryRoles {
        registrationId
        categoryId
        categoryName
        role
        eligibility
      }
    }
    registrations {
      id
      categoryId
      categoryName
      categoryEmoji
      status
    }
    matches {
      id
      eventId
      state
      startDate
      endDate
      homeRegistrationId
      awayRegistrationId
      categoryId
      categoryName
      categoryEmoji
      homeTeam {
        id
        name
        institution
        logoUrl
      }
      awayTeam {
        id
        name
        institution
        logoUrl
      }
    }
    joinQueueCount
`;

const CURRENT_USER_SPORTS_MATCH_OPERATIONS_FIELDS = `
  revision
    homeRegistrationId
    awayRegistrationId
    notes
    occurrencesJson
    readiness {
      ready
      issues {
        code
        message
        registrationId
        missing
        required
        actual
      }
    }
    rosters {
      id
      registrationId
      revision
      status
      team {
        id
        name
        institution
        logoUrl
      }
      entries {
        id
        attendanceSyncKey
        name
        role
        status
        checkedInAt
        shirtNumber
      }
    }
    officials {
      id
      attendanceSyncKey
      name
      role
      checkedInAt
    }
`;

const CURRENT_USER_SPORTS_OPERATIONAL_MATCH_DETAIL_FIELDS = `
  id
    eventId
    categoryId
    state
    timerStartedAt
    timerStartedAtUnixMs
    timerPausedAt
    timerPausedAtUnixMs
    elapsedBeforePauseMs
    periodTimers {
      periodNumber
      startedAtUnixMs
      pausedAtUnixMs
      elapsedBeforePauseMs
      scheduledStartOffsetMs
      capMs
      allowOvertime
    }
    overallTimerEnabled
    periodTimerEnabled
    timerPeriodDurationMs
    timerPeriodStartOffsetsMs
    timerAllowOvertime
    homeTeam {
      id
      name
      institution
      logoUrl
    }
    awayTeam {
      id
      name
      institution
      logoUrl
    }
    scoreboard {
      homeScore
      awayScore
      activePeriod
      periods {
        number
        label
        homeScore
        awayScore
        completed
      }
    }
    schedule {
      startDate
      endDate
      venueName
      courtLabel
      locationDescription
    }
`;

const CURRENT_USER_SPORTS_LINEUP_FIELDS = `
  matchId
    matchRevision
    registrationId
    homeRegistrationId
    awayRegistrationId
    eligibleMembers {
      registrationMemberId
      name
      role
      shirtNumber
    }
    roster {
      id
      revision
      status
      entries {
        id
        registrationMemberId
        role
        status
        checkedInAt
        shirtNumber
      }
    }
`;

const MY_TICKET_PURCHASES_FIELDS = `
  id
    eventId
    majorEventId
    ticketConfigId
    name
    emoji
    priceTierName
    amountCents
    status
    rejectionReason
    createdAt
    updatedAt
    receipt {
      id
      fileName
      mimeType
      sizeBytes
      uploadedAt
      imageUrl
      expiresAt
      processingStatus
    }
`;

const MY_WALLET_TICKETS_FIELDS = `
  id
    eventId
    name
    emoji
    description
    transferEligibilityDescription
    status
    transferable
    effectiveExpiresAt
    event {
      id
      name
      emoji
      type
      startsAt
      endsAt
      locationDescription
      publicUrl
    }
    holder {
      personId
      fullName
      firstName
      avatarUrl
      redactedIdentityDocument
    }
`;

const MY_TICKET_TRANSFERS_FIELDS = `
  incomingPending {
      id
      senderStatus
      recipientStatus
      submittedDestinationIdentityDocument
      ignoreReason
      initiatedByAdmin
      initiatingAdmin {
        personId
        firstName
        avatarUrl
      }
      createdAt
      updatedAt
      expiresFromListAt
      canCancel
      canAccept
      event {
        id
        name
        emoji
        type
        startsAt
        endsAt
        locationDescription
        publicUrl
      }
      sender {
        personId
        fullName
        firstName
        avatarUrl
        redactedIdentityDocument
      }
      recipient {
        personId
        fullName
        firstName
        avatarUrl
        redactedIdentityDocument
      }
      ticket {
        id
        eventId
        name
        emoji
        description
        transferEligibilityDescription
        status
        transferable
        effectiveExpiresAt
        event {
          id
          name
          emoji
          type
          startsAt
          endsAt
          locationDescription
          publicUrl
        }
        holder {
          personId
          fullName
          firstName
          avatarUrl
          redactedIdentityDocument
        }
      }
    }
    incomingIgnored {
      id
      senderStatus
      recipientStatus
      submittedDestinationIdentityDocument
      ignoreReason
      initiatedByAdmin
      initiatingAdmin {
        personId
        firstName
        avatarUrl
      }
      createdAt
      updatedAt
      expiresFromListAt
      canCancel
      canAccept
      event {
        id
        name
        emoji
        type
        startsAt
        endsAt
        locationDescription
        publicUrl
      }
      sender {
        personId
        fullName
        firstName
        avatarUrl
        redactedIdentityDocument
      }
      recipient {
        personId
        fullName
        firstName
        avatarUrl
        redactedIdentityDocument
      }
      ticket {
        id
        eventId
        name
        emoji
        description
        transferEligibilityDescription
        status
        transferable
        effectiveExpiresAt
        event {
          id
          name
          emoji
          type
          startsAt
          endsAt
          locationDescription
          publicUrl
        }
        holder {
          personId
          fullName
          firstName
          avatarUrl
          redactedIdentityDocument
        }
      }
    }
    outgoing {
      id
      senderStatus
      recipientStatus
      submittedDestinationIdentityDocument
      ignoreReason
      initiatedByAdmin
      initiatingAdmin {
        personId
        firstName
        avatarUrl
      }
      createdAt
      updatedAt
      expiresFromListAt
      canCancel
      canAccept
      event {
        id
        name
        emoji
        type
        startsAt
        endsAt
        locationDescription
        publicUrl
      }
      sender {
        personId
        fullName
        firstName
        avatarUrl
        redactedIdentityDocument
      }
      recipient {
        personId
        fullName
        firstName
        avatarUrl
        redactedIdentityDocument
      }
      ticket {
        id
        eventId
        name
        emoji
        description
        transferEligibilityDescription
        status
        transferable
        effectiveExpiresAt
        event {
          id
          name
          emoji
          type
          startsAt
          endsAt
          locationDescription
          publicUrl
        }
        holder {
          personId
          fullName
          firstName
          avatarUrl
          redactedIdentityDocument
        }
      }
    }
`;

const TICKET_TRANSFER_FIELDS = `
  id
    senderStatus
    recipientStatus
    submittedDestinationIdentityDocument
    ignoreReason
    initiatedByAdmin
    initiatingAdmin {
      personId
      firstName
      avatarUrl
    }
    createdAt
    updatedAt
    expiresFromListAt
    canCancel
    canAccept
    event {
      id
      name
      emoji
      type
      startsAt
      endsAt
      locationDescription
      publicUrl
    }
    sender {
      personId
      fullName
      firstName
      avatarUrl
      redactedIdentityDocument
    }
    recipient {
      personId
      fullName
      firstName
      avatarUrl
      redactedIdentityDocument
    }
    ticket {
      id
      eventId
      name
      emoji
      description
      transferEligibilityDescription
      status
      transferable
      effectiveExpiresAt
      event {
        id
        name
        emoji
        type
        startsAt
        endsAt
        locationDescription
        publicUrl
      }
      holder {
        personId
        fullName
        firstName
        avatarUrl
        redactedIdentityDocument
      }
    }
`;

export const USER_MCP_SELECTIONS = {
  me: `sub preferredUsername email roles permissions oidcScopes scopes`,
  currentUserCalendarFeedSettings: `enabled disabledAt disabledReason`,
  publicCertificateValidation: PUBLIC_CERTIFICATE_VALIDATION_FIELDS,
  downloadPublicCertificate: CERTIFICATE_DOWNLOAD_FIELDS,
  publicCertificateVerification: PUBLIC_CERTIFICATE_VERIFICATION_FIELDS,
  currentUserCertificateParticipation: `status actionTargetId`,
  currentUserCertificateCatalog: `items { targetType targetId certificate { id configId issuedAt config { id name scope certificateText certificateTemplate { id name } } certificateTemplate { id name } } } nextCursor`,
  currentUserCertificateArchiveStatus: `cooldownSeconds`,
  currentUserCertificates: `id configId issuedAt config { id name scope certificateText certificateTemplate { id name } } certificateTemplate { id name }`,
  currentUserStandaloneCertificateFolders: `id name emoji certificates { id configId issuedAt config { id name scope certificateText certificateTemplate { id name } } certificateTemplate { id name } }`,
  downloadCurrentUserCertificate: CERTIFICATE_DOWNLOAD_FIELDS,
  currentUserDefaultRedirect: ``,
  currentUserAttendanceCollectionEvents: `eventId collectorInformation event { id name startDate emoji majorEvent { id name } }`,
  currentUserAttendanceCollectionFeed: `personId eventId fullName identityDocument unespRole subscriptionStatus attendedAt status createdByMethod collectedByFirstName committedByFirstName`,
  currentUserAttendanceOralRoster: `personId eventId fullName identityDocument unespRole subscriptionStatus attendedAt status createdByMethod collectedByFirstName committedByFirstName`,
  currentUserEventAttendances: `eventId attendedAt event { id majorEventId eventGroupId }`,
  currentUserEventAttendance: CURRENT_USER_EVENT_ATTENDANCE_FIELDS,
  currentUserPendingOnlineAttendanceEvents: `eventId event { id name startDate emoji majorEvent { id name } }`,
  currentUserOrganizerInfo: CURRENT_USER_ORGANIZER_INFO_FIELDS,
  downloadCurrentUserEventSubscriberList: CERTIFICATE_DOWNLOAD_FIELDS,
  currentUserMapEventIds: ``,
  currentUserStandaloneEventSubscriptions: CURRENT_USER_STANDALONE_EVENT_SUBSCRIPTIONS_FIELDS,
  currentUserEventSubscription: CURRENT_USER_EVENT_SUBSCRIPTION_FIELDS,
  currentUserMajorEventEventSubscriptions: CURRENT_USER_EVENT_SUBSCRIPTION_FIELDS,
  currentUserRequiredImageLicenseAgreementInterruptions: `targetType eventId majorEventId rankedSubscriptionEnabled displayOrder`,
  currentUserEventGroupSubscriptions: CURRENT_USER_EVENT_GROUP_SUBSCRIPTIONS_FIELDS,
  currentUserSubscribedItems: `... on SubscribedSingleEventItem { event { id } } ... on SubscribedEventGroupItem { events { id } }`,
  currentUserEventGroupSubscription: CURRENT_USER_EVENT_GROUP_SUBSCRIPTIONS_FIELDS,
  eventsByMajorEventId: CURRENT_USER_STANDALONE_EVENT_SUBSCRIPTIONS_FIELDS,
  currentUserMajorEventSubscriptions: `id majorEventId subscriptionStatus amountPaid paymentDate paymentTier imageLicenseAgreementAccepted selectedEvents { id } majorEvent { id isPaymentRequired }`,
  currentUserMajorEventFeed: CURRENT_USER_MAJOR_EVENT_FEED_FIELDS,
  currentUserMajorEventSubscription: CURRENT_USER_MAJOR_EVENT_SUBSCRIPTION_FIELDS,
  currentUserMyDay: CURRENT_USER_MY_DAY_FIELDS,
  currentUserParticipationEvents: CURRENT_USER_STANDALONE_EVENT_SUBSCRIPTIONS_FIELDS,
  currentUserProfileContext: `sub email preferredUsername authenticatedUser { sub preferredUsername email roles permissions oidcScopes scopes } user { id name email } person { id name email phone identityDocument academicId }`,
  currentUserSubscriptionFeed: CURRENT_USER_SUBSCRIPTION_FEED_FIELDS,
  currentUserEventForms: CURRENT_USER_EVENT_FORMS_FIELDS,
  currentUserRequiredSubscriptionFormInterruptions: `formId linkId targetType eventId majorEventId displayOrder`,
  currentUserEventFormResponse: `id formId linkId targetType eventId majorEventId personId respondentName respondentEmail answersJson source submittedAt updatedAt`,
  currentUserEventFormResults: CURRENT_USER_EVENT_FORM_RESULTS_FIELDS,
  lecturerEventForms: CURRENT_USER_EVENT_FORMS_FIELDS,
  lecturerEventFormResults: CURRENT_USER_EVENT_FORM_RESULTS_FIELDS,
  editableEventMaterials: `links { id title url releaseAfterEvent } updatedAt editingFrozen editingBlocked pendingReview reviewRequired`,
  currentUserEventMaterials: `links { title url releaseAfterEvent } updatedAt nextReleaseAt`,
  eventCollectorInformation: ``,
  currentUserEventSubscriberInformation: `content`,
  currentUserEventSubscriberInformationList: `eventId content`,
  currentUserInterest: `id personId eventId eventGroupId majorEventId createdAt`,
  currentUserInterestState: `interest { id personId eventId eventGroupId majorEventId createdAt } subscribed endsAt enabled`,
  currentUserInterests: `id personId eventId eventGroupId majorEventId createdAt`,
  currentUserEventInterests: `id personId eventId eventGroupId majorEventId createdAt`,
  currentUserMajorEventReceipt: `id fileName mimeType sizeBytes uploadedAt expiresAt imageUrl processingStatus amountMatched nameMatched`,
  currentUserLecturerProfile: `id personId displayName biography selfEditingBlocked publishGoogleUserPicture googleUserPicture email whatsapp linkedin pendingReview`,
  publicPrizeDraws: PUBLIC_PRIZE_DRAWS_FIELDS,
  publicPrizeDrawAvailability: `targetType targetId drawCount`,
  publicEventSitemap: `pageCount entries { id updatedAt }`,
  publicMapEvents: `id name startDate endDate emoji latitude longitude locationLabel locationName locationDescription isVirtual`,
  publicEvents: PUBLIC_EVENTS_FIELDS,
  publicCalendarEvents: PUBLIC_CALENDAR_EVENTS_FIELDS,
  publicEvent: CURRENT_USER_STANDALONE_EVENT_SUBSCRIPTIONS_FIELDS,
  publicEventSubscriptionSummary: PUBLIC_EVENT_SUBSCRIPTION_SUMMARY_FIELDS,
  publicMajorEventSubscriptionPage: PUBLIC_MAJOR_EVENT_SUBSCRIPTION_PAGE_FIELDS,
  publicMajorEvents: PUBLIC_MAJOR_EVENT_CARD_FIELDS,
  publicMajorEvent: PUBLIC_MAJOR_EVENT_INFO_FIELDS,
  publicPlatformStats: `peopleCount eventsCount majorEventsCount certificatesCount`,
  serverVersion: ``,
  currentUserSportsPlayerApplications: `id tournamentId status participantStatus paymentStatus paymentTier imageLicenseAgreementAccepted reviewedAt reviewMessage requestedTeam { id name institution logoUrl } categories { id name division }`,
  publicSportsTournamentDetail: PUBLIC_SPORTS_TOURNAMENT_DETAIL_FIELDS,
  publicSportsMatchDetail: PUBLIC_SPORTS_MATCH_DETAIL_FIELDS,
  currentUserSportsTournamentDetail: CURRENT_USER_SPORTS_TOURNAMENT_DETAIL_FIELDS,
  currentUserSportsTeamWorkspace: CURRENT_USER_SPORTS_TEAM_WORKSPACE_FIELDS,
  currentUserSportsMatchOperations: CURRENT_USER_SPORTS_MATCH_OPERATIONS_FIELDS,
  currentUserSportsOperationalMatchDetail: CURRENT_USER_SPORTS_OPERATIONAL_MATCH_DETAIL_FIELDS,
  currentUserSportsLineup: CURRENT_USER_SPORTS_LINEUP_FIELDS,
  currentUserSportsAutoroute: `matchId teamId mode`,
  myTicketPurchaseOptions: `eventId majorEventId ticketConfigId name emoji description amountCents priceTierId priceTierName expiresAt event { id name emoji startDate endDate isPubliclyListed locationDescription }`,
  myTicketPurchases: MY_TICKET_PURCHASES_FIELDS,
  myWalletTickets: MY_WALLET_TICKETS_FIELDS,
  myWalletTicket: MY_WALLET_TICKETS_FIELDS,
  myTicketTransfers: MY_TICKET_TRANSFERS_FIELDS,
  ticketTransfer: TICKET_TRANSFER_FIELDS,
  publicEventWeather: PUBLIC_EVENT_WEATHER_FIELDS,
  requestPublicCertificatePreview: `imagePath`,
} as const;
