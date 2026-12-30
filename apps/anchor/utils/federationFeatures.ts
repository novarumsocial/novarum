// Optional parts of the federation protocol that older homeservers don't have.
// A homeserver lists the ones it supports in /.well-known/anchor/info. We only use one of them
// with a remote that lists it, so talking to an older homeserver keeps working the old way.
export const federationFeatures = [
  // one WebSocket per homeserver for every guild and DM, instead of one per guild or DM
  'realtime-mux',
  // one request per homeserver to tell it a user went online or offline
  'status-batch',
  // bots: adding them to guilds across homeservers, slash commands and interactions
  'bots',
  // group DMs: the host pushes each change to the members' homeservers (/federation/dms/sync)
  'group-dms',
  // /federation/channels/:id/messages takes an `offset` and answers with that page of the newest
  // messages, so listing a channel is one request instead of walking its whole history
  'message-offset-pages',
  // end-to-end encryption: identities, channel keys and messages longer than a plain one may be
  'e2ee',
  // moving an account to another homeserver (/federation/port)
  'identity-port',
] as const;

export type FederationFeature = (typeof federationFeatures)[number];

export const remoteSupports = (remote: { features: string[] }, feature: FederationFeature) =>
  remote.features.includes(feature);
