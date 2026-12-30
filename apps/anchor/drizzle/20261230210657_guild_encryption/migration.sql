CREATE TABLE "guild_move" (
	"guildId" text,
	"fromId" text,
	"toId" text,
	CONSTRAINT "guild_move_pkey" PRIMARY KEY("guildId","fromId","toId")
);
--> statement-breakpoint
ALTER TABLE "guild" ADD COLUMN "encrypted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "guild_move" ADD CONSTRAINT "guild_move_guildId_guild_id_fkey" FOREIGN KEY ("guildId") REFERENCES "guild"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "guild_move" ADD CONSTRAINT "guild_move_fromId_user_id_fkey" FOREIGN KEY ("fromId") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "guild_move" ADD CONSTRAINT "guild_move_toId_user_id_fkey" FOREIGN KEY ("toId") REFERENCES "user"("id") ON DELETE CASCADE;