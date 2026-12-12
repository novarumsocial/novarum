// Port of apps/frontend/src/lib/moderation.svelte.ts: leaving guilds, kicking and banning members.
use gpui_kit::{App, component::notification::Notification};
use serde::Deserialize;
use serde_json::json;

use crate::{
    api,
    models::{Author, MemberRole, PublicUser, Server},
    realtime_events::RemovalReason,
    state::{chat::Chat, session::Session, voice::Voice},
    ui,
    views::shell::ShellState,
};

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuildBan {
    pub user: PublicUser,
    pub reason: Option<String>,
    pub banned_by: Option<PublicUser>,
    pub created_at: String,
}

#[derive(Deserialize)]
struct Bans {
    bans: Vec<GuildBan>,
}

/// What the confirm dialog asks about (see views/moderation_dialog.rs).
#[derive(Debug, Clone, PartialEq)]
pub enum Pending {
    Leave(Server),
    Kick(Server, Author),
    Ban(Server, Author),
}

/// Whether `me` (with `my_role` in the guild) may kick or ban `member`: owners anyone, admins
/// plain members.
pub fn may_moderate(
    server: &Server,
    my_role: Option<MemberRole>,
    me: &str,
    member: &Author,
) -> bool {
    if !server.can_manage_channels || member.user_id == me || member.role == Some(MemberRole::Owner)
    {
        return false;
    }
    match my_role {
        Some(MemberRole::Owner) => true,
        Some(_) => member.role != Some(MemberRole::Admin),
        None => false,
    }
}

/// `canModerate`: whether the signed-in user may kick or ban `member`.
pub fn can_moderate(server: &Server, member: &Author, cx: &App) -> bool {
    let Some(me) = Session::user(cx).map(|user| user.id) else {
        return false;
    };
    let my_role = Chat::global(cx)
        .read(cx)
        .members
        .iter()
        .find(|item| item.user_id == me)
        .and_then(|item| item.role);
    may_moderate(server, my_role, &me, member)
}

/// The guild is gone for us: we left it, or were kicked or banned (then we say so).
pub fn guild_removed(guild_id: &str, reason: Option<RemovalReason>, cx: &mut App) {
    let chat = Chat::global(cx);
    let (name, in_call) = {
        let chat = chat.read(cx);
        let voice = Voice::global(cx).read(cx).channel_id.clone();
        let in_call = chat
            .channels_by_server
            .get(guild_id)
            .into_iter()
            .flatten()
            .flat_map(|category| &category.channels)
            .any(|channel| Some(&channel.id) == voice.as_ref());
        let name = chat
            .servers
            .iter()
            .find(|server| server.id == guild_id)
            .map(|server| server.name.clone());
        (name, in_call)
    };
    if in_call {
        ShellState::leave_voice(cx);
    }
    chat.update(cx, |chat, cx| chat.remove_guild(guild_id, cx));
    if let (Some(reason), Some(name)) = (reason, name) {
        let text = match reason {
            RemovalReason::Banned => format!("You were banned from {name}"),
            RemovalReason::Kicked => format!("You were removed from {name}"),
        };
        ui::toast(Notification::error(text), cx);
    }
}

/// Sends what the dialog confirmed. `reason` only goes with a ban.
pub async fn perform(pending: &Pending, reason: String) -> Result<(), String> {
    let result = match pending {
        Pending::Leave(server) => {
            api::post::<api::Ignored>(format!("/guilds/{}/leave", server.id), json!({})).await
        }
        Pending::Kick(server, member) => {
            api::delete::<api::Ignored>(format!("/guilds/{}/members/{}", server.id, member.user_id))
                .await
        }
        Pending::Ban(server, member) => {
            let reason = Some(reason).filter(|reason| !reason.is_empty());
            api::put::<api::Ignored>(
                format!("/guilds/{}/bans/{}", server.id, member.user_id),
                json!({ "reason": reason }),
            )
            .await
        }
    };
    result
        .map(|_| ())
        .map_err(|error| api::error_message(&error.body, "Something went wrong, try again."))
}

/// What the app does once `perform` went through.
pub fn performed(pending: &Pending, cx: &mut App) {
    match pending {
        Pending::Leave(server) => {
            guild_removed(&server.id, None, cx);
            ui::toast(
                Notification::success(format!("You left {}", server.name)),
                cx,
            );
        }
        Pending::Kick(server, member) | Pending::Ban(server, member) => {
            Chat::global(cx).update(cx, |chat, cx| {
                chat.remove_member(&server.id, &member.user_id, cx)
            });
            let done = if matches!(pending, Pending::Ban(..)) {
                "banned"
            } else {
                "kicked"
            };
            ui::toast(
                Notification::success(format!("{} was {done}", member.name())),
                cx,
            );
        }
    }
}

pub async fn list_bans(guild_id: String) -> Result<Vec<GuildBan>, String> {
    api::get::<Bans>(format!("/guilds/{guild_id}/bans"))
        .await
        .map(|bans| bans.bans)
        .map_err(|error| api::error_message(&error.body, "Could not load the bans."))
}

pub async fn unban(guild_id: String, user_id: String) -> Result<(), String> {
    api::delete::<api::Ignored>(format!("/guilds/{guild_id}/bans/{user_id}"))
        .await
        .map(|_| ())
        .map_err(|error| api::error_message(&error.body, "Could not lift the ban."))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(manage: bool) -> Server {
        Server {
            id: "g1".into(),
            name: "Guild".into(),
            initials: "G".into(),
            down: false,
            can_manage_channels: manage,
            owner: false,
            avatar_url: None,
            description: None,
            color: None,
            owner_id: None,
        }
    }

    fn member(id: &str, role: Option<MemberRole>) -> Author {
        Author {
            user_id: id.into(),
            username: id.into(),
            server: "novarum.me".into(),
            display_name: None,
            avatar_url: None,
            avatar_color: None,
            speaking_ring_color: None,
            banner_url: None,
            about: None,
            is_bot: false,
            status: None,
            role,
        }
    }

    #[test]
    fn owners_moderate_anyone_but_themselves() {
        let owner = Some(MemberRole::Owner);
        assert!(may_moderate(
            &server(true),
            owner,
            "me",
            &member("a", Some(MemberRole::Admin))
        ));
        assert!(may_moderate(
            &server(true),
            owner,
            "me",
            &member("m", Some(MemberRole::Member))
        ));
        assert!(!may_moderate(
            &server(true),
            owner,
            "me",
            &member("me", owner)
        ));
    }

    #[test]
    fn admins_moderate_only_plain_members() {
        let admin = Some(MemberRole::Admin);
        assert!(may_moderate(
            &server(true),
            admin,
            "me",
            &member("m", Some(MemberRole::Member))
        ));
        assert!(!may_moderate(
            &server(true),
            admin,
            "me",
            &member("a", Some(MemberRole::Admin))
        ));
        assert!(!may_moderate(
            &server(true),
            admin,
            "me",
            &member("o", Some(MemberRole::Owner))
        ));
    }

    #[test]
    fn nobody_moderates_without_managing_the_guild() {
        let member_role = Some(MemberRole::Member);
        assert!(!may_moderate(
            &server(false),
            Some(MemberRole::Owner),
            "me",
            &member("m", member_role)
        ));
        assert!(!may_moderate(
            &server(true),
            None,
            "me",
            &member("m", member_role)
        ));
    }
}
