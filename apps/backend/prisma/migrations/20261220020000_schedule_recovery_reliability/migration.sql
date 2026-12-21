ALTER TABLE "event_subscriptions" ADD COLUMN "reviewedScheduleAt" TIMESTAMP(3);
ALTER TABLE "major_event_subscription_event_selections" ADD COLUMN "reviewedScheduleAt" TIMESTAMP(3);

CREATE TABLE "EventScheduleNotificationOutbox" (
    "eventId" TEXT NOT NULL,
    "revision" TIMESTAMP(3) NOT NULL,
    "canceled" BOOLEAN NOT NULL,
    CONSTRAINT "EventScheduleNotificationOutbox_pkey" PRIMARY KEY ("eventId", "revision", "canceled")
);

CREATE INDEX "EventScheduleNotificationOutbox_revision_idx" ON "EventScheduleNotificationOutbox"("revision");
