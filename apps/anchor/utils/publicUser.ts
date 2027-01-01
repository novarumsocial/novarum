import { z } from 'zod';

export const userProfileSchema = z.object({
  displayName: z.string().max(64).nullable(),
  avatarUrl: z.url().nullable(),
  avatarColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .nullable(),
  speakingRingColor: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .nullable(),
  bannerUrl: z.url().nullable().optional().default(null),
  about: z.string().max(512).nullable().optional().default(null),
  isBot: z.boolean(),
});

export const publicUserSchema = userProfileSchema.extend({
  userId: z.string(),
  username: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-zA-Z0-9._]+$/),
  homeserver: z.string().min(1).max(255),
});

export type UserProfile = z.infer<typeof userProfileSchema>;
export type PublicUser = z.infer<typeof publicUserSchema>;

// Copied field by field, so a private column never gets out. Not parsed: rows were checked when they
// were written, routes check their responses, and a member list calls this thousands of times.
export function publicUser(user: Omit<PublicUser, 'userId'> & { id: string }): PublicUser {
  return {
    userId: user.id,
    username: user.username,
    homeserver: user.homeserver,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    avatarColor: user.avatarColor,
    speakingRingColor: user.speakingRingColor,
    bannerUrl: user.bannerUrl,
    about: user.about,
    isBot: user.isBot,
  };
}

export function userProfile(user: UserProfile): UserProfile {
  return userProfileSchema.parse(user);
}

// What a homeserver may change on our copy of one of its users. Whether it is a bot is settled
// when we first see it: flipping it later would let a homeserver dodge "remove bot".
export function remoteProfile(user: UserProfile) {
  const { isBot: _, ...profile } = userProfile(user);
  return profile;
}
