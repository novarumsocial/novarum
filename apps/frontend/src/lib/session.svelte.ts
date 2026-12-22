import { anchor } from '#lib/anchor.svelte.ts';
import { z } from 'zod';

type MeData = Awaited<ReturnType<typeof anchor.client.auth.me.get>>['data'];
export type SessionUser = NonNullable<MeData>['user'];

type LoginInput = {
  homeServer: string;
  username: string;
  password: string;
};

type SignupInput = {
  homeServer: string;
  username: string;
  displayName?: string;
  email: string;
  password: string;
  inviteCode?: string;
};

type SignOnSignupInput = {
  code: string;
  verifier: string;
  username: string;
  displayName?: string;
};

type SessionResult =
  | { ok: true; user: SessionUser }
  | { ok: false; error: string; cookieMissing?: boolean };

export type MfaMethod = 'EMAIL' | 'TOTP';
export type LoginResult =
  | SessionResult
  | { ok: true; mfa: { challenge: string; methods: MfaMethod[] } };

export function getErrorMessage(error: unknown, fallback: string) {
  const stringError = z.string().safeParse(error);
  if (stringError.success) return stringError.data;

  const apiError = z.object({ error: z.string() }).safeParse(error);
  if (apiError.success) return apiError.data.error;

  const validationError = z.object({ message: z.string() }).safeParse(error);
  if (validationError.success) return validationError.data.message;

  return fallback;
}

const accountsStorageKey = 'novarum:accounts';
const accountsSchema = z.array(
  z.object({
    homeServer: z.string(),
    username: z.string(),
    displayName: z.string().nullish(),
    avatarUrl: z.string().nullish(),
    avatarColor: z.string().nullish(),
  })
);
export type Account = z.infer<typeof accountsSchema>[number];

function getStoredAccounts() {
  if (typeof localStorage === 'undefined') return [];

  const stored = accountsSchema.safeParse(
    JSON.parse(localStorage.getItem(accountsStorageKey) ?? 'null')
  );
  return stored.success ? stored.data : [];
}

class SessionState {
  user = $state<SessionUser | null>(null);
  // one per homeserver: the session cookie is shared by every account on the same server
  accounts = $state<Account[]>(getStoredAccounts());
  loading = $state(false);
  initialized = $state(false);
  error = $state<string | null>(null);

  authenticated = $derived(Boolean(this.user));

  async refresh() {
    this.loading = true;
    this.error = null;

    try {
      const me = await anchor.client.auth.me.get();
      this.user = me.data?.user ?? null;
      if (this.user) this.remember(this.user);
      return this.user;
    } catch {
      this.user = null;
      this.error = 'Could not load your session.';
      return null;
    } finally {
      this.initialized = true;
      this.loading = false;
    }
  }

  async login(input: LoginInput): Promise<LoginResult> {
    this.loading = true;
    this.error = null;

    try {
      await anchor.setHomeServer(input.homeServer);

      const { data, error } = await anchor.client.auth.login.post({
        username: input.username,
        password: input.password,
      });

      if (error) {
        this.error = getErrorMessage(error.value, 'Could not sign you in.');
        return { ok: false, error: this.error };
      }

      if (data && 'mfaRequired' in data) {
        return {
          ok: true,
          mfa: { challenge: data.challenge, methods: data.methods },
        };
      }

      const sessionResult = await this.verifyNewSession('Sign-in');
      if (!sessionResult.ok) return sessionResult;

      return sessionResult;
    } catch (error) {
      this.error = getErrorMessage(error, 'Could not sign you in. Try again.');
      return { ok: false, error: this.error };
    } finally {
      this.loading = false;
    }
  }

  async completeMfa(challenge: string, method: MfaMethod, code: string): Promise<SessionResult> {
    this.loading = true;
    this.error = null;

    try {
      const { error } = await anchor.client.auth.login.mfa.post({ challenge, method, code });
      if (error) {
        this.error = getErrorMessage(error.value, 'Could not verify that code.');
        return { ok: false, error: this.error };
      }

      return await this.verifyNewSession('Verification');
    } catch (error) {
      this.error = getErrorMessage(error, 'Could not verify that code. Try again.');
      return { ok: false, error: this.error };
    } finally {
      this.loading = false;
    }
  }

  async sendMfaEmail(challenge: string) {
    try {
      const { error } = await anchor.client.auth.login.mfa.email.post({ challenge });
      if (error)
        return {
          ok: false as const,
          error: getErrorMessage(error.value, 'Could not send the code.'),
        };
      return { ok: true as const };
    } catch (error) {
      return {
        ok: false as const,
        error: getErrorMessage(error, 'Could not send the code. Try again.'),
      };
    }
  }

  async signup(input: SignupInput): Promise<SessionResult> {
    this.loading = true;
    this.error = null;

    try {
      await anchor.setHomeServer(input.homeServer);

      const { error } = await anchor.client.auth.signup.post({
        username: input.username,
        displayName: input.displayName,
        email: input.email,
        password: input.password,
        inviteCode: input.inviteCode || undefined,
      });

      if (error) {
        this.error = getErrorMessage(error.value, 'Could not create your account.');
        return { ok: false, error: this.error };
      }

      const sessionResult = await this.verifyNewSession('Account creation');
      if (!sessionResult.ok) return sessionResult;

      return sessionResult;
    } catch (error) {
      this.error = getErrorMessage(error, 'Could not create your account. Try again.');
      return { ok: false, error: this.error };
    } finally {
      this.loading = false;
    }
  }

  /** redeems what the sign-on provider sent back; a known account is signed in right away */
  async finishSignOn(code: string, verifier: string) {
    try {
      const { data, error } = await anchor.client.auth.sso.exchange.post({ code, verifier });
      if (error) {
        return {
          ok: false as const,
          error: getErrorMessage(error.value, 'Could not finish signing in.'),
        };
      }
      if (data.status !== 'login') return { ok: true as const, result: data };

      const session = await this.verifyNewSession('Sign-in');
      return session.ok ? { ok: true as const, result: data } : session;
    } catch (error) {
      return { ok: false as const, error: getErrorMessage(error, 'Could not finish signing in.') };
    }
  }

  async signOnSignup(input: SignOnSignupInput): Promise<SessionResult> {
    try {
      const { error } = await anchor.client.auth.sso.signup.post(input);
      if (error) {
        return {
          ok: false,
          error: getErrorMessage(error.value, 'Could not create your account.'),
        };
      }
      return await this.verifyNewSession('Account creation');
    } catch (error) {
      return { ok: false, error: getErrorMessage(error, 'Could not create your account.') };
    }
  }

  async switchAccount(homeServer: string) {
    await anchor.setHomeServer(homeServer);
    window.location.href = '/';
  }

  forget(homeServer: string) {
    this.setAccounts(this.accounts.filter((account) => account.homeServer !== homeServer));
  }

  private remember(user: SessionUser) {
    const account = {
      homeServer: anchor.homeServer,
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      avatarColor: user.avatarColor,
    };
    this.setAccounts([
      ...this.accounts.filter((other) => other.homeServer !== account.homeServer),
      account,
    ]);
  }

  private setAccounts(accounts: Account[]) {
    this.accounts = accounts;
    localStorage.setItem(accountsStorageKey, JSON.stringify(accounts));
  }

  async logout() {
    this.loading = true;
    this.error = null;

    try {
      await anchor.client.auth.logout.post();
    } finally {
      this.user = null;
      this.initialized = true;
      this.loading = false;
    }
  }

  private async verifyNewSession(action: string): Promise<SessionResult> {
    const result = await this.verifyNewSessionOnce(action);
    if (result.ok) return result;

    await new Promise((resolve) => setTimeout(resolve, 1000));
    return this.verifyNewSessionOnce(action);
  }

  private async verifyNewSessionOnce(action: string): Promise<SessionResult> {
    try {
      const { data, error, response } = await anchor.client.auth.me.get();
      if (error) {
        if (response.status === 401) {
          this.error = `${action} succeeded, but the server could not verify the new session. Try again.`;
          return { ok: false, error: this.error, cookieMissing: true };
        }

        this.error = getErrorMessage(
          error.value,
          `${action} succeeded, but the server could not verify the new session.`
        );
        return { ok: false, error: this.error };
      }

      if (!data?.user) {
        this.error = `${action} succeeded, but the server returned no authenticated session.`;
        return { ok: false, error: this.error };
      }

      this.user = data.user;
      this.remember(data.user);
      this.initialized = true;
      return { ok: true, user: data.user };
    } catch (error) {
      this.error = getErrorMessage(
        error,
        `${action} succeeded, but the new session could not be verified. Check your connection and try again.`
      );
      return { ok: false, error: this.error };
    }
  }
}

export const session = new SessionState();

export function useSession() {
  return session;
}

// user ids are per server, so a message from a federated guild or DM carries the remote one
export function isSelf(author: { username: string; server: string } | undefined) {
  const handle = session.user?.handle.toLowerCase();
  return !!author && `@${author.username}:${author.server}`.toLowerCase() === handle;
}
