# Monitoring Anchor

Anchor can serve [Prometheus](https://prometheus.io) metrics, and this folder has a
[Grafana](https://grafana.com) dashboard for them.

## Turn the metrics on

They are off by default. Add this to `config.toml`:

```toml
[metrics]
listen_port = 9464
# only this machine can connect by default. Prometheus in a container needs "0.0.0.0"
hostname = "127.0.0.1"
# optional: Prometheus has to send this as a bearer token (at least 16 characters)
# token = "..."
```

They are served at `http://<hostname>:9464/metrics`, on a port of their own. Don't put that port
behind your public URL, and set a `token` if anyone else can reach it.

## Run Prometheus and Grafana

If Anchor runs on this machine, with `hostname = "0.0.0.0"`:

```sh
GRAFANA_ADMIN_PASSWORD=... docker compose up -d
```

Grafana is at http://localhost:3000 (user `admin`) and opens on the dashboard. Both only listen on
this machine. If you already have a Grafana, import `grafana/anchor.json` into it instead.

## Alerts

`alerts.yml` has three, and the Prometheus above loads them:

- `AnchorDown`: Prometheus can't reach Anchor for 2 minutes. It expects the scrape job to be called
  `anchor`.
- `AnchorServerErrors`: more than 5% of the requests, and at least 10, get a server error. 502s don't
  count, because they mean another homeserver or a sign-on provider is down.
- `AnchorJobFailing`: most runs of a background job fail for 10 minutes.

They show up at http://localhost:9090/alerts and in Grafana under Alerting. To be told about them,
add an [Alertmanager](https://prometheus.io/docs/alerting/latest/alertmanager/) to `prometheus.yml`
with where to send them (email, Discord, a webhook...).

## What the metrics cover

Everything is declared in `utils/metrics.ts`, `modules/metrics` and, for values that are read when
Prometheus asks, next to the state they describe (`liveGauge`).

No metric names a user, guild, channel, message or homeserver. Keep it that way when adding one: a
label may only have a small, fixed set of values. To find out which homeserver is failing, look at
Anchor's logs.

Totals like users, guilds and table sizes come from the database and are counted once a minute.
Metrics start from zero when Anchor restarts, except those.

## Changing the dashboard

Edit it in Grafana, then save the JSON (Export, with "Export for sharing externally" off) over
`grafana/anchor.json`. A test checks that every metric it and the alerts use exists.
