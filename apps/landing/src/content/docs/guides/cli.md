---
title: 'Admin CLI'
description: 'CLI usage instructions'
---

The CLI is a useful tool to interact with Anchor and perform various tasks.

The usual way to run the CLI is inside the docker container and executing the Anchor binary:

```bash
docker exec -it anchor ./anchor cli <command> [options]
```

## Promoting and demoting as homeserver admin

- To promote: `promote-admin <username>`
- To demote: `demote-admin <username>`

This will allow access to the admin panel for the given user. Use carefully!

## Signup invites

With `invite_only = true` under `[auth]`, password sign-ups need one of these codes.

- `create-signup-invite [--uses <n>] [--days <n>]`: prints a new code. Without options it never runs out or expires.
- `list-signup-invites`: every code with its uses and expiry.
- `revoke-signup-invite <code>`: deletes a code.

## Update migrations

### Computing avatar colors

A new feature has been added to compute avatar colors based on the user's avatar image.  
To calculate existing avatars, run `compute-avatar-color` with no option. It will take a few seconds, but when it's done voice channels should look better.

### WEBP reprocessing

User profile pictures, banners and guild icons are now stored in webp to save space and bandwith. To reprocess existing images, run `reprocess-webp` with no option. Note that it will take a bit!

### Resizing images

Anchor now shrinks uploaded profile pictures, guild icons and group icons to fit 256×256, and banners to fit 960×320, so they load faster and browsers can cache them. To shrink the ones uploaded before, run `resize-images` with no option. Images that are already small enough are left alone, so it's safe to run more than once.

:::note
Realtime user changes aren't sent to simplify the code, so real changes will only be visible after all clients have refreshed their app.
:::
