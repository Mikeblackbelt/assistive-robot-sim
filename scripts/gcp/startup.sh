#!/bin/bash
# Steady Step: render the SIMULATED walkthrough videos on a throwaway Compute Engine VM
# (Debian 12 or Ubuntu 22.04, x86_64, no GPU: WebGL runs in SwiftShader). Used as the VM's
# startup-script; see scripts/gcp/README.md for the operator's sequence.
#
# Parameters come from instance metadata (attributes):
#   repo_url          https clone URL of the public repo (required; no credentials are used)
#   commit            commit SHA to render (required; 40 hex chars recommended)
#   cuts              cuts to render, e.g. 60+hero (',' '+' or spaces; "none" = stills only). Default 60+hero
#   stills            optional check stills, e.g. 60:900+hero:2400 (cut:frame), rendered first
#   workers           parallel Chrome workers, or "auto" (= min(vCPUs/4, RAM GiB/3))
#   crf               optional x264 CRF (default 18, as in video/README.md)
#   preset            optional x264 preset (default medium, as video/render.mjs)
#   stay_up_minutes   optional: after the run, stop in N minutes instead of now (default 0)
#   keep_up_minutes   optional: on a later boot after DONE/FAILED, stop after N minutes (default 120)
#   puppeteer_version optional: puppeteer-core version if video/ has no lockfile (default 25.16.0)
#   render_parallel   optional: contents of scripts/gcp/render_parallel.mjs (used before the repo copy)
#
# Outputs in /var/render/out: cut mp4s, .srt files, stills/, logs/, render_info.json,
# manifest.json + manifest.txt, status.txt, render.log, and DONE or FAILED.
# Log: /var/log/render.log (also on the serial console through the guest agent).
# The script is idempotent: after an interruption (Spot preemption, max-run-duration stop) the
# next boot resumes; once DONE or FAILED exists it never renders again and leaves the VM up so
# the outputs can be copied (it stops itself after keep_up_minutes).
set -euo pipefail
umask 022

LOG=/var/log/render.log
BASE=/var/render
OUT="$BASE/out"
REPO="$BASE/repo"
RHOME=/var/lib/ssrender
RUSER=ssrender  # not "render": Debian already has a system group of that name (GPU access)
STATUS="$OUT/status.txt"
MD=http://metadata.google.internal/computeMetadata/v1/instance/attributes
CHROME_PATH=/usr/bin/google-chrome-stable
export DEBIAN_FRONTEND=noninteractive GIT_TERMINAL_PROMPT=0 LC_ALL=C.UTF-8

mkdir -p "$BASE" "$OUT"
chmod 755 "$BASE"
exec > >(tee -a "$LOG") 2>&1

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }
PHASE=start
status() { PHASE="$1"; printf '%s %s\n' "$(date -u +%FT%TZ)" "$1" > "$STATUS"; log "== $1"; }
die() { log "ERROR: $*"; exit 1; }
md() { curl -fsS --retry 5 --retry-delay 2 -H 'Metadata-Flavor: Google' "$MD/$1" 2>/dev/null || true; }

# one run at a time (the script may be re-run by hand: sudo google_metadata_script_runner startup)
exec 9>/var/lock/steady-step-render.lock
if ! flock -n 9; then log "another render is already running; exiting"; exit 0; fi

log "==== Steady Step render: boot $(cat /proc/sys/kernel/random/boot_id)"

# ---------- metadata ----------
REPO_URL="$(md repo_url)"
COMMIT="$(md commit)"
CUTS="$(md cuts)"; CUTS="${CUTS:-60+hero}"
STILLS="$(md stills)"
WORKERS="$(md workers)"; WORKERS="${WORKERS:-auto}"
CRF="$(md crf)"; CRF="${CRF:-18}"
PRESET="$(md preset)"; PRESET="${PRESET:-medium}"
STAY_UP="$(md stay_up_minutes)"; STAY_UP="${STAY_UP:-0}"
KEEP_UP="$(md keep_up_minutes)"; KEEP_UP="${KEEP_UP:-120}"
PPTR="$(md puppeteer_version)"; PPTR="${PPTR:-25.16.0}"

[[ "$STAY_UP" =~ ^[0-9]{1,4}$ ]] || STAY_UP=0
[[ "$KEEP_UP" =~ ^[0-9]{1,4}$ && "$KEEP_UP" -ge 1 ]] || KEEP_UP=120

# a finished run is never repeated: leave the VM up for copying, then stop it
for f in DONE FAILED; do
  if [[ -f "$OUT/$f" ]]; then
    log "found $OUT/$f from an earlier boot: not rendering again."
    log "the VM stays up for copying and stops itself in $KEEP_UP min (cancel: sudo shutdown -c)."
    sed 's/^/  /' "$OUT/$f" || true
    shutdown -h "+$KEEP_UP" "Steady Step render finished earlier; stopping" || true
    exit 0
  fi
done

INTERRUPTED=0
finish() {
  local rc=$?
  set +e
  local state
  state="$(systemctl is-system-running 2>/dev/null)"
  if [[ "$INTERRUPTED" == 1 || "$state" == stopping ]]; then
    # preemption, max-run-duration or a manual stop: no FAILED, the next boot resumes
    printf '%s interrupted during %s (rc %s); the next boot resumes\n' "$(date -u +%FT%TZ)" "$PHASE" "$rc" > "$STATUS"
    log "interrupted during $PHASE (rc $rc); the next boot resumes"
    cp -f "$LOG" "$OUT/render.log" 2>/dev/null; sync
    return
  fi
  if [[ "$rc" -ne 0 || ! -f "$OUT/DONE" ]]; then
    sleep 1   # let tee flush the last lines into the log
    {
      echo "FAILED at $(date -u +%FT%TZ) during phase: $PHASE (exit code $rc)"
      echo "commit=$COMMIT cuts=$CUTS stills=$STILLS workers=$WORKERS"
      echo "---- last lines of $LOG ----"
      tail -n 60 "$LOG"
    } > "$OUT/FAILED.tmp"
    mv -f "$OUT/FAILED.tmp" "$OUT/FAILED"
    printf '%s FAILED during %s\n' "$(date -u +%FT%TZ)" "$PHASE" > "$STATUS"
    echo "==== FAILED (this goes to the serial console too) ===="
    cat "$OUT/FAILED"
  fi
  cp -f "$LOG" "$OUT/render.log" 2>/dev/null
  sync
  if [[ "$STAY_UP" -gt 0 ]]; then
    log "stopping the VM in $STAY_UP min (stay_up_minutes)"
    shutdown -h "+$STAY_UP" "Steady Step render finished; stopping" || shutdown -h now
  else
    log "stopping the VM now"
    shutdown -h now
  fi
}
trap 'INTERRUPTED=1; exit 143' TERM INT HUP
trap finish EXIT

status validate
[[ -n "$REPO_URL" ]] || die "metadata repo_url is not set"
[[ "$REPO_URL" =~ ^https://[A-Za-z0-9._/-]+$ ]] || die "repo_url must be a plain https URL without credentials"
[[ "$COMMIT" =~ ^[0-9a-fA-F]{7,40}$ ]] || die "metadata commit must be a commit SHA (7-40 hex chars)"
COMMIT="${COMMIT,,}"
[[ "$CUTS" =~ ^[A-Za-z0-9_,+\ -]+$ ]] || die "bad cuts: $CUTS"
[[ -z "$STILLS" || "$STILLS" =~ ^[A-Za-z0-9_:,+\ -]+$ ]] || die "bad stills: $STILLS"
[[ "$WORKERS" == auto || "$WORKERS" =~ ^[0-9]{1,3}$ ]] || die "workers must be a number or auto"
[[ "$CRF" =~ ^[0-9]{1,2}$ ]] || die "bad crf: $CRF"
[[ "$PRESET" =~ ^(ultrafast|superfast|veryfast|faster|fast|medium|slow|slower|veryslow)$ ]] || die "bad preset: $PRESET"
[[ "$PPTR" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "bad puppeteer_version: $PPTR"
[[ "$(uname -m)" == x86_64 ]] || die "needs an x86_64 machine type (Google Chrome has no arm64 .deb)"
if [[ "${CUTS,,}" == none ]]; then CUTS=""; fi
[[ -n "$CUTS" || -n "$STILLS" ]] || die "nothing to do: cuts=none and no stills"
log "repo_url=$REPO_URL commit=$COMMIT cuts=${CUTS:-none} stills=${STILLS:-none} workers=$WORKERS crf=$CRF preset=$PRESET"
log "machine: $(nproc) vCPUs, $(awk '/MemTotal/ {printf "%.1f GiB", $2/1048576}' /proc/meminfo), $(. /etc/os-release && echo "$PRETTY_NAME")"

retry() {
  local n=1
  until "$@"; do
    if (( n >= 4 )); then return 1; fi
    log "retry $n: $*"; sleep $(( n * 15 )); n=$(( n + 1 ))
  done
}

# ---------- packages ----------
status packages
APT=(apt-get -y -q -o DPkg::Lock::Timeout=900)
retry "${APT[@]}" update
retry "${APT[@]}" install --no-install-recommends ca-certificates curl git ffmpeg xz-utils fontconfig \
  fonts-dejavu fonts-noto-core fonts-liberation procps util-linux

status node
if ! command -v node >/dev/null || (( $(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0) < 22 )); then
  # official tarball, checked against the release's SHASUMS256.txt; puppeteer-core 25 needs Node >= 22.12
  NODE_DIST=https://nodejs.org/dist/latest-v22.x
  TMPD="$(mktemp -d)"
  retry curl -fsSL "$NODE_DIST/SHASUMS256.txt" -o "$TMPD/SHASUMS256.txt"
  NODE_TAR="$(awk '$2 ~ /^node-v22\.[0-9]+\.[0-9]+-linux-x64\.tar\.xz$/ {print $2; exit}' "$TMPD/SHASUMS256.txt")"
  [[ -n "$NODE_TAR" ]] || die "could not find the Node 22 linux-x64 tarball in SHASUMS256.txt"
  retry curl -fsSL "$NODE_DIST/$NODE_TAR" -o "$TMPD/$NODE_TAR"
  (cd "$TMPD" && grep " $NODE_TAR\$" SHASUMS256.txt | sha256sum -c -) || die "Node tarball checksum mismatch"
  rm -rf /opt/node && mkdir -p /opt/node
  tar -xJf "$TMPD/$NODE_TAR" -C /opt/node --strip-components=1
  ln -sf /opt/node/bin/node /opt/node/bin/npm /opt/node/bin/npx /usr/local/bin/
  rm -rf "$TMPD"
fi
log "node $(node --version), npm $(npm --version)"

status chrome
if [[ ! -x "$CHROME_PATH" ]]; then
  TMPD="$(mktemp -d)"
  retry curl -fsSL https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -o "$TMPD/chrome.deb"
  chmod 644 "$TMPD/chrome.deb"; chmod 755 "$TMPD"   # apt's _apt user must be able to read it
  retry "${APT[@]}" install "$TMPD/chrome.deb"
  rm -rf "$TMPD"
fi
log "$("$CHROME_PATH" --version)"
log "$(ffmpeg -hide_banner -version | head -n 1)"

# Chrome refuses to run as root without --no-sandbox, which video/render.mjs does not pass:
# everything from here runs as an unprivileged user
status user
if ! id "$RUSER" >/dev/null 2>&1; then
  useradd --system --user-group --create-home --home-dir "$RHOME" --shell /usr/sbin/nologin "$RUSER"
fi
chown "$RUSER:$RUSER" "$BASE" "$OUT"
[[ -d "$REPO" ]] && chown -R "$RUSER:$RUSER" "$REPO"
as_render() {
  runuser -u "$RUSER" -- env HOME="$RHOME" PATH=/usr/local/bin:/usr/bin:/bin GIT_TERMINAL_PROMPT=0 \
    CHROME_PATH="$CHROME_PATH" LC_ALL=C.UTF-8 "$@"
}

# ---------- repo at the exact commit ----------
status checkout
if [[ ! -d "$REPO/.git" ]]; then
  rm -rf "$REPO"
  as_render git init -q "$REPO"
  as_render git -C "$REPO" remote add origin "$REPO_URL"
fi
as_render git -C "$REPO" remote set-url origin "$REPO_URL"
HEAD_NOW="$(as_render git -C "$REPO" rev-parse -q --verify HEAD 2>/dev/null || true)"
if [[ "$HEAD_NOW" != "$COMMIT"* ]]; then
  if [[ ${#COMMIT} -eq 40 ]]; then
    retry as_render git -C "$REPO" fetch -q --depth 1 origin "$COMMIT"
    as_render git -C "$REPO" checkout -q --force --detach FETCH_HEAD
  else
    # an abbreviated SHA cannot be fetched by itself: fetch the branches and resolve it
    retry as_render git -C "$REPO" fetch -q origin '+refs/heads/*:refs/remotes/origin/*'
    as_render git -C "$REPO" checkout -q --force --detach "$COMMIT"
  fi
fi
HEAD_NOW="$(as_render git -C "$REPO" rev-parse HEAD)"
[[ "$HEAD_NOW" == "$COMMIT"* ]] || die "checked out $HEAD_NOW, expected $COMMIT"
log "repo at $HEAD_NOW: $(as_render git -C "$REPO" log -1 --format=%s)"
for f in video/render.mjs video/make_srt.mjs video/storyboard.json video/video.html; do
  [[ -f "$REPO/$f" ]] || die "$f is missing at commit $COMMIT"
done

status npm
if [[ -f "$REPO/video/package-lock.json" ]]; then
  (cd "$REPO/video" && retry as_render npm ci --no-audit --no-fund)
elif grep -q '"puppeteer-core"' "$REPO/video/package.json"; then
  (cd "$REPO/video" && retry as_render npm install --no-audit --no-fund --no-package-lock)
else
  # video/package.json declares no dependencies: install the renderer's only one explicitly
  (cd "$REPO/video" && retry as_render npm install --no-save --no-package-lock --no-audit --no-fund "puppeteer-core@$PPTR")
fi
(cd "$REPO/video" && as_render node --input-type=module -e \
  "const p = await import('puppeteer-core'); console.log('puppeteer-core ok', typeof p.default.launch)") \
  || die "puppeteer-core is not importable from video/"

# render_parallel.mjs: from metadata if given (lets an uncommitted copy be used), else the repo's
RP="$BASE/render_parallel.mjs"
if curl -fsS -H 'Metadata-Flavor: Google' "$MD/render_parallel" -o "$RP.tmp" 2>/dev/null && [[ -s "$RP.tmp" ]]; then
  mv -f "$RP.tmp" "$RP"; log "render_parallel.mjs from metadata ($(sha256sum "$RP" | cut -c1-12))"
elif [[ -f "$REPO/scripts/gcp/render_parallel.mjs" ]]; then
  rm -f "$RP.tmp"; cp -f "$REPO/scripts/gcp/render_parallel.mjs" "$RP"; log "render_parallel.mjs from the repo"
else
  rm -f "$RP.tmp"; die "no render_parallel.mjs: pass it as metadata (render_parallel) or commit scripts/gcp/ at $COMMIT"
fi
chmod 644 "$RP"
as_render node --check "$RP"

# fonts: video.js asks for Bahnschrift / "Segoe UI" / Consolas, which Linux does not have
status fonts
for fam in system-ui sans-serif monospace Bahnschrift 'Segoe UI' Consolas; do
  log "fc-match '$fam' -> $(fc-match "$fam")"
done

RPARGS=(--video-dir "$REPO/video" --out "$OUT" --workers "$WORKERS" --gl swiftshader)

if [[ -n "$STILLS" ]]; then
  status stills
  as_render node "$RP" "${RPARGS[@]}" --stills "$STILLS"
fi

if [[ -n "$CUTS" ]]; then
  status "render ${CUTS}"
  as_render node "$RP" "${RPARGS[@]}" --cuts "$CUTS" --crf "$CRF" --preset "$PRESET"
fi

status manifest
as_render node "$RP" --video-dir "$REPO/video" --out "$OUT" --manifest --chrome "$CHROME_PATH"
sed 's/^/  /' "$OUT/manifest.txt"

{
  echo "DONE at $(date -u +%FT%TZ)"
  echo "commit=$HEAD_NOW cuts=${CUTS:-none} stills=${STILLS:-none} workers=$WORKERS crf=$CRF preset=$PRESET"
  echo "boot started $(uptime -s), $(nproc) vCPUs"
} > "$OUT/DONE.tmp"
mv -f "$OUT/DONE.tmp" "$OUT/DONE"
status done
log "outputs in $OUT"
