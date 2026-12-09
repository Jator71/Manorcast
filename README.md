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
# Optional: set NOVNC_PASSWORD in .env, and uncomment the devices: lines in docker-compose.yml if you have /dev/dri.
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

Environment variables keep their `PRISMCAST_` names (`PRISMCAST_DATA_DIR` and so on), and many log lines and help pages still say PrismCast. That is on
purpose: it keeps merges from PrismCast small.

## Roadmap

ManorCast 0.2 is being built in steps. Done so far: the PrismCast 2.0.1 base, the changes above and the Docker image. Next:

1. **Dedicated screen per tuner.** Each tuner gets its own virtual display sized exactly to the capture, its own Chrome and its own audio sink, so a stream
   is never a background tab and doesn't share a compositor with other streams. The aim is steadier 60 fps with several channels playing.
2. **Login sync across tuners**, so you log in once and every tuner's Chrome profile follows.
3. **Adaptive frame rate per source** (30 or 60 fps, learned from the source), carried over from ManorCast 1.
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
