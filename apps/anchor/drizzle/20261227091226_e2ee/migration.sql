CREATE TABLE "channel_canvas_update" (
	"id" bigserial PRIMARY KEY,
	"channelId" text NOT NULL,
	"update" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_key_share" (
	"keyId" text,
	"userId" text,
	"share" text NOT NULL,
	CONSTRAINT "channel_key_share_pkey" PRIMARY KEY("keyId","userId")
);
--> statement-breakpoint
CREATE TABLE "channel_key" (
	"id" text PRIMARY KEY,
	"channelId" text NOT NULL,
	"bundle" text NOT NULL,
	"header" text NOT NULL,
	"signature" text NOT NULL,
	"createdAt" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "guild_move" (
	"guildId" text,
	"fromId" text,
	"toId" text,
	CONSTRAINT "guild_move_pkey" PRIMARY KEY("guildId","fromId","toId")
);
--> statement-breakpoint
CREATE TABLE "identity_key" (
	"userId" text PRIMARY KEY,
	"bundle" text NOT NULL,
	"fingerprint" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_port" (
	"userId" text,
	"from" text,
	"signature" text NOT NULL,
	"createdAt" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "identity_port_pkey" PRIMARY KEY("userId","from")
);
--> statement-breakpoint
CREATE INDEX "channel_canvas_update_channelId_id_idx" ON "channel_canvas_update" ("channelId","id");--> statement-breakpoint
CREATE INDEX "channel_key_share_userId_idx" ON "channel_key_share" ("userId");--> statement-breakpoint
CREATE INDEX "channel_key_channelId_idx" ON "channel_key" ("channelId");--> statement-breakpoint
CREATE INDEX "identity_port_from_idx" ON "identity_port" ("from");--> statement-breakpoint
ALTER TABLE "channel_canvas_update" ADD CONSTRAINT "channel_canvas_update_channelId_channel_id_fkey" FOREIGN KEY ("channelId") REFERENCES "channel"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "channel_key_share" ADD CONSTRAINT "channel_key_share_keyId_channel_key_id_fkey" FOREIGN KEY ("keyId") REFERENCES "channel_key"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "channel_key_share" ADD CONSTRAINT "channel_key_share_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "channel_key" ADD CONSTRAINT "channel_key_channelId_channel_id_fkey" FOREIGN KEY ("channelId") REFERENCES "channel"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "guild_move" ADD CONSTRAINT "guild_move_guildId_guild_id_fkey" FOREIGN KEY ("guildId") REFERENCES "guild"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "guild_move" ADD CONSTRAINT "guild_move_fromId_user_id_fkey" FOREIGN KEY ("fromId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "guild_move" ADD CONSTRAINT "guild_move_toId_user_id_fkey" FOREIGN KEY ("toId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity_key" ADD CONSTRAINT "identity_key_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity_port" ADD CONSTRAINT "identity_port_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;