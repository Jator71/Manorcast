#!/bin/bash
# Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
#
# chrome-no-sandbox.sh: Chrome wrapper for the container image - runs Chrome without its sandbox and with Intel VA-API hardware video encoding enabled.
#
# Chrome honors only the last --enable-features switch on its command line, and Puppeteer appends one of its own after the wrapper's, so the wrapper folds every
# --enable-features value it is handed into the container's VA-API feature list and passes Chrome a single switch. Every other argument passes through unchanged.

# mCast: ChromeOSHWVBREncoding lets the VA-API encoder hold a variable bitrate. Without it Chrome on Linux encodes in hardware only at a constant rate.
features="VaapiVideoDecoder,VaapiVideoEncoder,AcceleratedVideoEncoder,VaapiIgnoreDriverChecks,ChromeOSHWVBREncoding"
args=()

for arg in "$@"; do
  case "$arg" in
    --enable-features=*)
      extra="${arg#--enable-features=}"
      if [ -n "$extra" ]; then
        features="${features},${extra}"
      fi
      ;;
    *)
      args+=("$arg")
      ;;
  esac
done

# The container's Xvfb display has no window manager, so nothing moves, resizes or maximizes the Chrome window, and without a size Chrome falls back to its default
# or to a stale placement saved in the profile. When the entrypoint hands the wrapper the display size, the window is placed at the display's origin and sized to
# fill it, so it fits noVNC and VNC clients. Window arguments passed after these still take precedence.
window=()

if [ -n "$SCREEN_WIDTH" ] && [ -n "$SCREEN_HEIGHT" ]; then
  window=("--window-position=0,0" "--window-size=${SCREEN_WIDTH},${SCREEN_HEIGHT}")
fi

# mCast: Chrome cannot read a refresh rate from the Xvfb display, so it paces its compositor from a guess and the page's player drops 15-30% of a 60 fps
# source's frames before the capture ever sees them. Turning off vsync and the frame rate limit lets every decoded frame through (measured on an Intel host:
# 0-1% dropped, captures at 59-60 fps). MANORCAST_CHROME_VSYNC=on restores Chrome's own pacing.
pacing=("--disable-gpu-vsync" "--disable-frame-rate-limit")

if [ "${MANORCAST_CHROME_VSYNC:-}" = "on" ]; then
  pacing=()
fi

# mCast: MANORCAST_CHROME_GL sets Chrome's GL switches (for example "--use-gl=angle --use-angle=gl-egl"), and MANORCAST_CHROME_FLAGS appends extra switches, so
# a Chrome experiment can be tried by editing the stack instead of waiting for a build. Neither is set by default.
read -r -a gl <<< "${MANORCAST_CHROME_GL:-}"
read -r -a extra <<< "${MANORCAST_CHROME_FLAGS:-}"

exec /usr/bin/google-chrome-stable --no-sandbox --disable-setuid-sandbox --disable-gpu-sandbox --ignore-gpu-blocklist "${pacing[@]}" "${gl[@]}" "--enable-features=${features}" \
  "${window[@]}" "${extra[@]}" "${args[@]}"
