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
