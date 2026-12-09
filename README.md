<p align="center"><img src="prismcast.svg" alt="ManorCast" width="200"></p>

# ManorCast

**Browser-based live TV capture for Channels DVR, Plex and IPTV clients, served as HLS and MPEG-TS, and installed with Docker.**

ManorCast plays live channels from the streaming services and TV Everywhere sites you already subscribe to in Google Chrome, captures them, and serves
them on your network:

- as **HLS** for Channels DVR (`/playlist`),
- as **MPEG-TS** for Jellyfin, Dispatcharr, VLC and other IPTV clients (`/playlist/mpegts`),
- and as an **HDHomeRun tuner** for Plex.

ManorCast is a fork of [PrismCast](https://github.com/hjdhjd/prismcast) by HJD, and almost all of it is HJD's work: the web interface, the service and
channel catalog, the capture engine, recovery, and channel sources with failover. ManorCast keeps that code, adds the changes listed below, and merges
PrismCast releases as they come out. Please report ManorCast problems [here](https://github.com/Jator71/Manorcast/issues), not to PrismCast.

It doesn't remove or get around DRM. Chrome plays each channel the way it would on your desktop, after you log in with your own account.

## Install with Docker

| You need | Details |
|---------------|---------|
| A computer that stays on | A 64-bit Intel or AMD machine running Docker. ARM machines and Apple Silicon Macs aren't supported by the image. |
| Memory | 2 GB or more, plus more for each channel playing at once. |
| A GPU (recommended) | An Intel or AMD GPU passed into the container (`/dev/dri`) takes most of the encoding load off the CPU. |
| A browser for the webUI | Safari 27.2 or later, or Chrome 157 or later. |
| Your TV services | Most channels only play once you've logged in to a service you subscribe to. |

```bash
mkdir manorcast && cd manorcast
curl -O https://raw.githubusercontent.com/Jator71/Manorcast/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/Jator71/Manorcast/main/.env.example
# Optional: uncomment the devices: lines in docker-compose.yml if you have /dev/dri.
docker compose up -d
```

Then:

1. Open `http://<your-server>:5589` for the ManorCast web interface.
2. Open `http://<your-server>:6080/vnc.html` to see the container's Chrome and log in to your streaming services once. The logins are kept in the
   `manorcast-data` volume.
3. In ManorCast, pick your services under **Channels → Services**.
4. Add ManorCast to your player:
   - **Channels DVR:** Settings → Add Source → Custom Channels, Stream Format **HLS**, URL `http://<your-server>:5589/playlist`.
   - **Plex:** Live TV & DVR → Set up → enter `<your-server>:5004` as the HDHomeRun address.
   - **Jellyfin, Dispatcharr, VLC and other IPTV clients:** M3U URL `http://<your-server>:5589/playlist/mpegts`.

VNC and noVNC have no password by default, so keep ports 5900 and 6080 on a trusted network. To require one, set `NOVNC_PASSWORD` in `.env`
(VNC uses its first eight characters) and recreate the container.

**Portainer:** create `/opt/docker/mcast/data` on the host, then paste [`docker/portainer-stack.yml`](docker/portainer-stack.yml) into Stacks → Add stack →
Web editor. It keeps ManorCast's data in that folder.

To update: `docker compose pull && docker compose up -d` in the same folder. Your settings, channels and logins stay in the volume.

To build the image yourself instead of pulling it: `docker build -t manorcast:local .` from a clone of this repository, and set `image: manorcast:local`
in `docker-compose.yml`.

## Versions

ManorCast is numbered by generation, separately from PrismCast: **0.1** was the private fork of PrismCast 1.14, and **0.2** is this public fork, built on
**PrismCast 2.0.1**. [Changelog.md](Changelog.md) lists what each ManorCast release changed and which PrismCast release it is built on.

To publish a release: set `version` in `package.json`, add its entry at the top of `Changelog.md`, merge, then create a GitHub release with the tag
`v<version>` (for example `v0.2.0`). CI then publishes `ghcr.io/jator71/manorcast:<version>` and `:latest`.

## What ManorCast changes

| Area | PrismCast | ManorCast |
| --- | --- | --- |
| Name in the web interface, CLI and HDHomeRun tuner | PrismCast | ManorCast |
| CLI command | `prismcast` | `manorcast` |
| Data folder | `~/.prismcast` | `~/.manorcast` (`/root/.manorcast` in the container) |
| Docker image | `ghcr.io/hjdhjd/prismcast` (installs from npm) | `ghcr.io/jator71/manorcast` (built from this repository) |
| Update check | new PrismCast release on npm | new ManorCast release on GitHub |
| MPEG-TS playlist | MPEG-TS only through the HDHomeRun tuner | also `GET /playlist/mpegts`: the same playlist and query parameters as `/playlist`, with each channel at `/stream/<channel>` |
| Logo | the PrismCast prism | the ManorCast "Roofline M" |
| Capture screen | every stream is a tab in one shared Chrome window | optional dedicated screen per tuner (`MANORCAST_TUNERS`), see below |
| Frame rate | one setting for every channel | each channel's source rate is learned, and the channel captures at 30 or 60 fps to match |

Environment variables keep their `PRISMCAST_` names (`PRISMCAST_DATA_DIR` and so on), and many log lines and help pages still say PrismCast. That is on
purpose: it keeps merges from PrismCast small.

## Philo

ManorCast adds Philo as a TV service. It is a source on the 42 channels in the list that Philo carries (AXS TV, HGTV, Food Network, Discovery, Hallmark
and so on), alongside the other services, so failover works as it does for the rest. To use it, turn Philo on under **Channels → Services**, then log in to
Philo once in the container's Chrome (noVNC). Philo signs in with a code sent by email or text. ManorCast reads your Philo lineup from Philo's own guide, opens
each channel by its link, and jumps to the live point, since Philo otherwise starts the current program from the beginning.

## Dedicated-screen tuners

Set `MANORCAST_TUNERS` in `.env` to the number of streams you want to capture on dedicated screens (1 to 8, default 0 = off). Each tuner gets:

- its own virtual display (Xvfb `:70`, `:71` and so on), sized exactly to the quality preset;
- its own Chrome, with the capture extension and a profile in `tuners/tuner-N` inside the data folder;
- a copy of the main Chrome's profile (cookies, site storage and the rest of your logins, without caches), taken when the tuner starts and taken again
  before its next stream whenever you log in to something new in the main Chrome.

A stream on a tuner is the only page on its screen, always in front, so Chrome never throttles it as a background tab and it shares no compositor with
other streams. When every tuner is busy, or one fails to start, the stream falls back to PrismCast's shared window, so a stream never fails because of the
pool. Tuners start on first use and stay warm for the next stream. Linux only (that includes the Docker image).

**Which channels use a tuner.** By default every channel is Auto: it takes a tuner when one is free. Two settings under **Settings → Dedicated-screen
tuners** change that, each a comma-separated list of channel keys where `*` matches the rest of a key:

- **Dedicated-Screen Channels**, for example `espn*, acc*, sec*`: these always take a free tuner, and if none is free the log says so and the channel
  uses the shared window.
- **Shared-Window Channels**, for example `cnn, cnbc, fnc, msnow`: these never take a tuner, which keeps the tuners free for the channels that need 60 fps.

When both lists match a channel, the more specific entry wins (a tie goes to the shared window). So Dedicated `espn*` with Shared `*` puts every
ESPN channel, ACC Network (`espnacc`) and SEC Network (`espnsec`) included, on a tuner and everything else in the shared window.

The same lists can be set with `MANORCAST_DEDICATED_CHANNELS` and `MANORCAST_SHARED_CHANNELS`. A channel's key is shown in its row on the Channels tab.

Each tuner Chrome uses roughly 300 to 500 MB of memory, so size `MANORCAST_TUNERS` to your machine. The noVNC page shows the main Chrome only: log in there.

## Adaptive frame rate

ManorCast measures each channel's source video 5 and 90 seconds into a stream, and remembers the result in `manorcast-frame-rates.json` in the data folder.
The next time the channel plays, it captures at 60 fps if the source runs at 55 fps or more, and at 30 fps otherwise, never above the frame rate set in
ManorCast's settings. A channel that hasn't been measured yet uses the setting.

## Roadmap

ManorCast 0.2 is being built in steps. Done so far: the PrismCast 2.0.1 base, the changes above and the Docker image. Next:

1. ~~**Dedicated screen per tuner.**~~ Done, see above. Audio comes from each tab's own capture, so no per-tuner audio sink is needed.
2. ~~**Login sync across tuners.**~~ Done: each tuner runs on a copy of the main profile.
3. ~~**Adaptive frame rate per source.**~~ Done, see above.
4. **Screen-grab capture as a fallback**, with GPU encoding where the container has one.
5. **Login health alerts** through ntfy or a webhook, and an **external tuner API** for apps such as FastChannels.

Items 1 and 4 are ideas from [FastChannels](https://github.com/kineticman/FastChannels)' Built-in Capture, and items 2 and 5 from
[Charon](https://github.com/nuken/Charon). Neither project publishes a license, so ManorCast reuses their ideas only and none of their code.

## Development

You need Node.js 22.20 or later to run ManorCast and Node.js 24 or later for the test suite, plus Google Chrome.

```bash
npm ci
npm run build
npm start          # or: node dist/index.js
npm run lint && npm run typecheck && npm test
```

### Pulling in PrismCast updates

```bash
git remote add upstream https://github.com/hjdhjd/prismcast.git   # once
git fetch upstream --tags
git merge v<new version>    # for example v2.0.2
```

Conflicts are usually on the lines this fork renames (see the table above): keep ManorCast's name and paths and take everything else from PrismCast.

## Credits and license

- [PrismCast](https://github.com/hjdhjd/prismcast) by HJD, which ManorCast is built on. PrismCast's own README is kept in [PRISMCAST.md](PRISMCAST.md),
  and parts of it describe PrismCast's npm and Homebrew installs, which ManorCast doesn't offer.
- [Chrome Capture for Channels](https://github.com/fancybits/chrome-capture-for-channels) by the Channels DVR team, which PrismCast grew from.

ManorCast is released under the [ISC License](LICENSE.md), the same license as PrismCast, with HJD's copyright notice kept.
