<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="branding/mcast-wordmark-transparent.svg">
    <img src="branding/mcast-wordmark-light.svg" alt="mCast" width="360">
  </picture>
</p>

# mCast

mCast was called ManorCast until 0.2.4. Existing installs keep their data: see [Moving from ManorCast](#moving-from-manorcast).

**Browser-based live TV capture for Channels DVR, Plex and IPTV clients, served as HLS and MPEG-TS, and installed with Docker.**

mCast plays live channels from the streaming services and TV Everywhere sites you already subscribe to in Google Chrome, captures them, and serves
them on your network:

- as **HLS** for Channels DVR (`/playlist`),
- as **MPEG-TS** for Jellyfin, Dispatcharr, VLC and other IPTV clients (`/playlist/mpegts`),
- and as an **HDHomeRun tuner** for Plex.

mCast is a fork of [PrismCast](https://github.com/hjdhjd/prismcast) by HJD, and almost all of it is HJD's work: the web interface, the service and
channel catalog, the capture engine, recovery, and channel sources with failover. mCast keeps that code, adds the changes listed below, and merges
PrismCast releases as they come out. Please report mCast problems [here](https://github.com/Jator71/mCast/issues), not to PrismCast.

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
mkdir mcast && cd mcast
curl -O https://raw.githubusercontent.com/Jator71/mCast/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/Jator71/mCast/main/.env.example
# Optional: uncomment the devices: lines in docker-compose.yml if you have /dev/dri.
docker compose up -d
```

Then:

1. Open `http://<your-server>:5589` for the mCast web interface.
2. Open `http://<your-server>:6080/vnc.html` to see the container's Chrome and log in to your streaming services once. The logins are kept in the
   `manorcast-data` volume (it keeps its ManorCast-era name so existing installs keep their data).
3. In mCast, pick your services under **Channels → Services**.
4. Add mCast to your player:
   - **Channels DVR:** Settings → Add Source → Custom Channels, Stream Format **HLS**, URL `http://<your-server>:5589/playlist`.
   - **Plex:** Live TV & DVR → Set up → enter `<your-server>:5004` as the HDHomeRun address.
   - **Jellyfin, Dispatcharr, VLC and other IPTV clients:** M3U URL `http://<your-server>:5589/playlist/mpegts`.

VNC and noVNC have no password by default, so keep ports 5900 and 6080 on a trusted network. To require one, set `NOVNC_PASSWORD` in `.env`
(VNC uses its first eight characters) and recreate the container.

**Portainer:** create `/opt/docker/mcast/data` on the host, then paste [`docker/portainer-stack.yml`](docker/portainer-stack.yml) into Stacks → Add stack →
Web editor. It keeps mCast's data in that folder.

To update: `docker compose pull && docker compose up -d` in the same folder. Your settings, channels and logins stay in the volume.

To build the image yourself instead of pulling it: `docker build -t mcast:local .` from a clone of this repository, and set `image: mcast:local`
in `docker-compose.yml`.

## Moving from ManorCast

Your settings, channels, logins and tuner profiles carry over. Only the image name changes:

- **Portainer:** in your stack, change the image to `ghcr.io/jator71/mcast:latest` (the service and container are now named `mcast` in
  [`docker/portainer-stack.yml`](docker/portainer-stack.yml)), keep the `/root/.manorcast` volume line as it is, and update the stack with
  **Re-pull image** and **Prune services** on, so the old `manorcast` container is removed and frees its ports.
- **Docker Compose:** download the new `docker-compose.yml`, or change `image:` to `ghcr.io/jator71/mcast`, then `docker compose up -d --remove-orphans`.
  The volume is still `manorcast-data`.
- The data folder is still `~/.manorcast` (`/root/.manorcast` in the container), and the `MANORCAST_*` environment variables keep their names.

## Versions

mCast is numbered by generation, separately from PrismCast: **0.1** was the private fork of PrismCast 1.14, and **0.2** is this public fork, built on
**PrismCast 2.0.1**. [Changelog.md](Changelog.md) lists what each mCast release changed and which PrismCast release it is built on.

To publish a release: set `version` in `package.json`, add its entry at the top of `Changelog.md`, merge, then create a GitHub release with the tag
`v<version>` (for example `v0.2.0`). CI then publishes `ghcr.io/jator71/mcast:<version>` and `:latest`.

## What mCast changes

| Area | PrismCast | mCast |
| --- | --- | --- |
| Name in the web interface, CLI and HDHomeRun tuner | PrismCast | mCast |
| CLI command | `prismcast` | `mcast` (the old `manorcast` name still works) |
| Data folder | `~/.prismcast` | `~/.manorcast` (`/root/.manorcast` in the container) |
| Docker image | `ghcr.io/hjdhjd/prismcast` (installs from npm) | `ghcr.io/jator71/mcast` (built from this repository) |
| Update check | new PrismCast release on npm | new mCast release on GitHub |
| MPEG-TS playlist | MPEG-TS only through the HDHomeRun tuner | also `GET /playlist/mpegts`: the same playlist and query parameters as `/playlist`, with each channel at `/stream/<channel>` |
| Logo | the PrismCast prism | the mCast faceted prism "m" with a broadcast signal |
| Capture screen | every stream is a tab in one shared Chrome window | optional dedicated screen per tuner (`MANORCAST_TUNERS`), see below |
| Frame rate | one setting for every channel | each channel's source rate is learned, and the channel captures at 30 or 60 fps to match |
| Browser identity | Chrome's own (Linux in Docker) | Windows Chrome on sites that need it (`MANORCAST_BROWSER_IDENTITY`), see below |

Environment variables keep their `PRISMCAST_` names (`PRISMCAST_DATA_DIR` and so on), and many log lines and help pages still say PrismCast. That is on
purpose: it keeps merges from PrismCast small.

## Philo

mCast adds Philo as a TV service. It is a source on the 42 channels in the list that Philo carries (AXS TV, HGTV, Food Network, Discovery, Hallmark
and so on), alongside the other services, so failover works as it does for the rest. To use it, turn Philo on under **Channels → Services**, then log in to
Philo once in the container's Chrome (noVNC). Philo signs in with a code sent by email or text. mCast reads your Philo lineup from Philo's own guide, opens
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

**Which channels use a tuner.** A channel tries a tuner first only when you ask for it, and every other channel captures in the shared window. Two ways
to ask, which add together:

- Check **Use dedicated tuner** in the channel's edit dialog (Channels tab, edit the channel). It is kept in channel export and import.
- List channel keys in **Settings → Dedicated-screen tuners → Dedicated-Screen Channels** (or `MANORCAST_DEDICATED_CHANNELS`), comma-separated, where
  `*` matches anything: `espn*` covers ESPN, ESPN2, ESPNU, ESPNews, ACC Network (`espnacc`) and SEC Network (`espnsec`). A channel's key is shown in its
  row on the Channels tab.

When every tuner is busy, a dedicated channel uses the shared window and the log says so.

Each tuner Chrome uses roughly 300 to 500 MB of memory, so size `MANORCAST_TUNERS` to your machine. The noVNC page shows the main Chrome only: log in there.

## Browser identity

Some web players support only Windows and macOS and stall when they see Chrome on Linux. Verizon's Fios TV is one: its login hangs in the container's
Chrome (noVNC too) and works from a Windows PC. mCast can make its Chrome present itself as Windows Chrome, consistently in every place a site looks: the
User-Agent string, the `Sec-CH-UA-Platform` client hints, `navigator.userAgentData` and `navigator.platform`, all at the real Chrome version. It applies to
the main Chrome and to every dedicated-screen tuner.

Set it in **Settings → Chrome → Browser Identity** (or `MANORCAST_BROWSER_IDENTITY`):

- **auto** (the default): Windows only on the sites in **Windows Identity Sites** (`MANORCAST_WINDOWS_IDENTITY_SITES`, default `verizon.com`, which
  covers `tv.verizon.com` and Verizon's login pages), Chrome's own identity everywhere else. Add a domain there if another service stalls the same way.
  A tab that opens one of those sites keeps the Windows identity until it closes.
- **windows**: Windows on every site.
- **native**: never change Chrome's identity, as PrismCast runs it.

Windows is not the default for every site because a site that believes it is talking to Windows may ask for things Linux Chrome cannot give it (such as
a stricter Widevine level), and channels that play today should keep playing. The Docker image already runs Google Chrome, with Google's Widevine, not
Chromium. Both settings take effect when Chrome next starts (restart the container).

## Adaptive frame rate

mCast measures each channel's source video 5 and 90 seconds into a stream, and remembers the result in `manorcast-frame-rates.json` in the data folder.
The next time the channel plays, it captures at 60 fps if the source runs at 55 fps or more, and at 30 fps otherwise, never above the frame rate set in
mCast's settings. A channel that hasn't been measured yet uses the setting.

## Roadmap

mCast 0.2 is being built in steps. Done so far: the PrismCast 2.0.1 base, the changes above and the Docker image. Next:

1. ~~**Dedicated screen per tuner.**~~ Done, see above. Audio comes from each tab's own capture, so no per-tuner audio sink is needed.
2. ~~**Login sync across tuners.**~~ Done: each tuner runs on a copy of the main profile.
3. ~~**Adaptive frame rate per source.**~~ Done, see above.
4. **Screen-grab capture as a fallback**, with GPU encoding where the container has one.
5. **Login health alerts** through ntfy or a webhook, and an **external tuner API** for apps such as FastChannels.

Items 1 and 4 are ideas from [FastChannels](https://github.com/kineticman/FastChannels)' Built-in Capture, and items 2 and 5 from
[Charon](https://github.com/nuken/Charon). Neither project publishes a license, so mCast reuses their ideas only and none of their code.

## Development

You need Node.js 22.20 or later to run mCast and Node.js 24 or later for the test suite, plus Google Chrome.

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

Conflicts are usually on the lines this fork renames (see the table above): keep mCast's name and paths and take everything else from PrismCast.

## Credits and license

- [PrismCast](https://github.com/hjdhjd/prismcast) by HJD, which mCast is built on. PrismCast's own README is kept in [PRISMCAST.md](PRISMCAST.md),
  and parts of it describe PrismCast's npm and Homebrew installs, which mCast doesn't offer.
- [Chrome Capture for Channels](https://github.com/fancybits/chrome-capture-for-channels) by the Channels DVR team, which PrismCast grew from.

mCast is released under the [ISC License](LICENSE.md), the same license as PrismCast, with HJD's copyright notice kept.
