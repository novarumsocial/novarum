CREATE TABLE "identity_port" (
	"userId" text,
	"from" text,
	"signature" text NOT NULL,
	"createdAt" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "identity_port_pkey" PRIMARY KEY("userId","from")
);
--> statement-breakpoint
CREATE INDEX "identity_port_from_idx" ON "identity_port" ("from");--> statement-breakpoint
ALTER TABLE "identity_port" ADD CONSTRAINT "identity_port_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;