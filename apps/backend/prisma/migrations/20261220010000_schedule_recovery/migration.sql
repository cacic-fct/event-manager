-- Cancellation archives an event through the existing deletedAt filter. These
-- optional columns distinguish it from deletion and retain the replacement.
ALTER TABLE "events"
  ADD COLUMN "canceledAt" TIMESTAMP(3),
  ADD COLUMN "replacementEventId" TEXT;

-- Historical references, not ownership links. An archived predecessor must
-- never change the audience of the destination registration.
ALTER TABLE "event_subscriptions"
  ADD COLUMN "replacedEventId" TEXT,
  ADD COLUMN "replacedAt" TIMESTAMP(3),
  ADD COLUMN "reviewedScheduleRevision" TEXT;

ALTER TABLE "major_event_subscription_event_selections"
  ADD COLUMN "replacedEventId" TEXT,
  ADD COLUMN "replacedAt" TIMESTAMP(3),
  ADD COLUMN "reviewedScheduleRevision" TEXT;

-- Preserve the original activity after a transfer, including successive replacements.
ALTER TABLE "major_event_subscriptions"
  ADD COLUMN "canceledEventIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "event_subscriptions" ADD COLUMN "reviewedScheduleAt" TIMESTAMP(3);
ALTER TABLE "major_event_subscription_event_selections" ADD COLUMN "reviewedScheduleAt" TIMESTAMP(3);

CREATE TABLE "EventScheduleNotificationOutbox" (
    "eventId" TEXT NOT NULL,
    "revision" TIMESTAMP(3) NOT NULL,
    "canceled" BOOLEAN NOT NULL,
    CONSTRAINT "EventScheduleNotificationOutbox_pkey" PRIMARY KEY ("eventId", "revision", "canceled")
);

CREATE INDEX "EventScheduleNotificationOutbox_revision_idx" ON "EventScheduleNotificationOutbox"("revision");

CREATE TABLE "EventScheduleDeliveryOutbox" (
    "eventId" TEXT NOT NULL,
    "revision" TIMESTAMP(3) NOT NULL,
    "canceled" BOOLEAN NOT NULL,
    "nextDispatchAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recipientSnapshot" BOOLEAN NOT NULL DEFAULT FALSE,
    "notificationCompleted" BOOLEAN NOT NULL DEFAULT FALSE,
    "projectionEventIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "formIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    CONSTRAINT "EventScheduleDeliveryOutbox_pkey" PRIMARY KEY ("eventId", "revision", "canceled")
);

CREATE INDEX "EventScheduleDeliveryOutbox_nextDispatchAt_revision_idx"
    ON "EventScheduleDeliveryOutbox"("nextDispatchAt", "revision");

CREATE TABLE "EventCancellationParticipant" (
    "eventId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3),
    "reviewedRevision" TEXT,
    CONSTRAINT "EventCancellationParticipant_pkey" PRIMARY KEY ("eventId", "personId"),
    CONSTRAINT "EventCancellationParticipant_eventId_fkey" FOREIGN KEY ("eventId")
        REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "EventCancellationParticipant_personId_fkey" FOREIGN KEY ("personId")
        REFERENCES "people"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "EventCancellationParticipant_personId_idx" ON "EventCancellationParticipant"("personId");
