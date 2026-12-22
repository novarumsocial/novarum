---
layout: ../layouts/Legal.astro
title: Privacy Policy
description: What the Novarum apps and the novarum.me server know about you, and what happens to it.
updated: 22 December 2026
---

Hi, I'm Izan. I build Novarum and run the novarum.me server on my own. This page explains what I know about you, why, and how to make me forget it.

> **Short version:** I keep what a chat app needs to work. No ads, no selling data, no AI training. Messages aren't end-to-end encrypted, and talking to people on other servers means those servers get what you send there.

## Who's responsible

> **Short version:** Me, for novarum.me and the official apps. Other servers have their own admins.

The data controller is **Izan Gil**, an individual in Spain. For anything about privacy, write to [privacy@novarum.me](mailto:privacy@novarum.me).

This policy covers:

- the **novarum.me** server, which is the default one in the apps
- the official **Novarum** apps for web, desktop and mobile
- this website

Novarum is federated, which means anyone can run their own server. If your account is on another server, its admin decides what happens to your account and messages, and their privacy policy applies to those. For you, this one only covers the app itself.

## What I keep

> **Short version:** Your account, what you post, and a few technical bits.

| What           | Details                                                                | Why                                                  |
| -------------- | ---------------------------------------------------------------------- | ---------------------------------------------------- |
| Account        | Email, username, password (stored only as a hash), two-factor settings | To let you log in and recover your account           |
| Profile        | Display name, picture, banner, bio, colours, online status             | To show you to other people                          |
| What you post  | Messages, files, reactions to buttons and commands, channel canvases   | It's a chat app                                      |
| Connections    | Friends, guilds, DMs, bans, bots you create                            | To know who can see and do what                      |
| Reading state  | What you've read, mentions, notification settings                      | Unread badges and notifications                      |
| Sessions       | When you logged in and when that login expires                         | To keep you logged in, for up to a year              |
| Push devices   | An address from your push service and its encryption keys              | To send notifications, if you turn them on           |
| Technical data | IP address, and basic request details                                  | To deliver the service, limit abuse and fix problems |
| Emails to me   | Whatever you write, including reports                                  | To answer you and act on reports                     |

Your profile is public: anyone who knows your username can look it up, even without an account. Your email is never part of it.

**Calls** go through my server and I don't record them.

## App updates

> **Short version:** The mobile app tells me which version it runs, with a random ID.

The new mobile app checks for updates on a service I run on Cloudflare. It sends a random installation ID, your platform, the app version, and whether an update worked. It isn't linked to your Novarum account. I use it to spot broken updates. Detailed records are kept for around 90 days, and summary statistics for up to 400 days.

The desktop app checks for updates on GitHub, so GitHub sees your IP address.

## Can I read your messages?

> **Short version:** Technically yes, because they aren't end-to-end encrypted. I only look at messages that get reported to me, or when the law forces me to.

I run the server, so I could access what's stored on it. I don't browse private messages or guilds. I look at a message only when:

- someone who can see it reports it to me
- a valid legal order requires it

If I need more context for a report, I'll ask the person who sent it.

People in a conversation can of course read, copy or report what's in it, and so can bots that were added to a guild.

## Other servers

> **Short version:** If you talk to someone on another server, that server gets what you send there. I can't control what it does next.

When you add a friend, join a guild or open a DM hosted on another server, that server receives:

- your public profile and online status
- the messages and files you send there
- your activity there, such as typing or joining a call

Your email, password and push devices are never sent.

Pictures and files from other servers load directly from them, and calls hosted there connect to them, so those servers can see your IP address. They're run by independent people who may be outside the EU, and their own policies apply.

## Who helps me run this

> **Short version:** A few hosting companies. I don't sell your data to anyone.

The main server and its database are on my own hardware, at home in Spain. I also use:

| Company    | What for                                               | Where                              |
| ---------- | ------------------------------------------------------ | ---------------------------------- |
| Cloudflare | Protects the server, delivers files, hosts app updates | US, worldwide network              |
| Vercel     | Hosts the web app and this website                     | US, worldwide network              |
| Backblaze  | Stores uploaded files                                  | US company, files stored in the EU |
| Migadu     | Email                                                  | Switzerland                        |
| Loops      | Newsletter, only if you subscribe                      | US                                 |

Notifications travel through your device's push service: Google, Apple, Mozilla, Microsoft, or the UnifiedPush app you chose. Their content is encrypted, so the push service can't read it.

The download page gets the latest version numbers from GitHub through a relay run by Notesnook, which sees your IP address.

Some of these companies are in, or can access data from, the United States. Those transfers rely on the safeguards the GDPR provides for this: the EU-US Data Privacy Framework or the European Commission's standard contractual clauses. Switzerland is covered by an EU decision that says its protection is adequate.

I may also share data with the police or a court when the law requires it, or to report child sexual abuse or a threat to someone's life.

## Why I'm allowed to

> **Short version:** Mostly because you asked me to run your account.

Under the GDPR I need a legal reason for each use:

- **Our agreement** (the [terms](/terms)): your account, messages, calls and federation.
- **Legitimate interest:** security, stopping abuse, handling reports, and making sure app updates work.
- **Your consent:** push notifications and the newsletter. You can turn them off whenever you like.
- **Legal obligation:** valid orders, and reports the law requires me to make.

I don't profile you or make automated decisions about you.

## How long I keep it

> **Short version:** Until you delete it or your account. Backups take up to 30 more days.

- **Messages you delete** are removed from the server straight away, along with their files. Copies of files can stay in Cloudflare's cache for up to a year.
- **Your account** stays until you ask me to delete it.
- **Backups** are deleted after 30 days at most, so deleted things can survive there until then.
- **Reports** are kept for as long as I need them to handle the case, an appeal or a legal duty.
- **Other companies' technical logs** follow their own retention periods.

## Deleting your account

> **Short version:** Email me and it's gone. Your messages stay as "Deleted user", unless you ask me to erase those too.

Write to [privacy@novarum.me](mailto:privacy@novarum.me) from the email on your account, with your username. I'll do it within 30 days at most.

**Deleted:** your email, password, profile, sessions, push devices, friendships, settings and bots.

**Kept, without your name:** the messages and files you sent on novarum.me, shown as "Deleted user" so conversations still make sense for everyone else. A message can still say who you are if you wrote that in it, so **if you want your messages and files erased too, just say so in the email** and I'll do it.

**Reserved:** your username, so that nobody else can take it and pass as you.

I'll also ask the servers you talked to to delete their copies when I can, but I can't force them. If your account is on another server, ask its admin instead.

## Cookies

> **Short version:** One login cookie and your settings. No tracking, so no banner.

The login cookie keeps you signed in for up to a year. Your browser or app also stores things like your theme, language and chosen server on your device.

## Your rights

> **Short version:** It's your data. Ask me and I'll sort it out.

You can ask me to give you a copy of your data, correct it, delete it, limit how I use it, or move it elsewhere. You can also object to uses based on legitimate interest, and withdraw your consent at any time.

Email [privacy@novarum.me](mailto:privacy@novarum.me). It's free, and I'll answer within a month. If I get it wrong, you can complain to the [Spanish data protection agency (AEPD)](https://www.aepd.es) or the one in your country.

## Age

> **Short version:** 13 or older, or more if your country says so.

You need to be at least 13, or older if your country sets a higher age for agreeing to this on your own. In Spain that's 14. If you think someone younger has an account, tell me and I'll delete it.

## Security

> **Short version:** I take care of it, but nothing is perfect.

Connections are encrypted, passwords are hashed, and you can turn on two-factor login. If a breach puts you at serious risk, I'll tell you and the AEPD as the law requires. Please don't use Novarum for secrets that would really hurt you if they leaked.

## Changes

> **Short version:** I'll tell you before anything important changes.

If I change something important, I'll announce it in the app or by email before it applies. Older versions are [on GitHub](https://github.com/novarumsocial/novarum/commits/main/apps/landing/src/pages/privacy.md), because of course they are.
