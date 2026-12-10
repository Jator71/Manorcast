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

# mCast: Chrome initializes VA-API only when ANGLE runs on GL-EGL (or Vulkan). On X11 ANGLE defaults to GLX, which leaves chrome://gpu's Video Acceleration
# Information empty and every capture on the CPU, so the wrapper asks for GL-EGL. MANORCAST_CHROME_GL overrides the pair (for example "--use-angle=vulkan"), and
# MANORCAST_CHROME_FLAGS appends extra switches, so a GPU fix can be tried by editing the stack instead of waiting for a build.
read -r -a gl <<< "${MANORCAST_CHROME_GL:---use-gl=angle --use-angle=gl-egl}"
read -r -a extra <<< "${MANORCAST_CHROME_FLAGS:-}"

exec /usr/bin/google-chrome-stable --no-sandbox --disable-setuid-sandbox --disable-gpu-sandbox --ignore-gpu-blocklist "${gl[@]}" "--enable-features=${features}" \
  "${window[@]}" "${extra[@]}" "${args[@]}"
