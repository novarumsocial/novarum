ALTER TYPE "push_kind" ADD VALUE 'APNS';--> statement-breakpoint
ALTER TABLE "push_subscription" ADD COLUMN "callEndpoint" text;