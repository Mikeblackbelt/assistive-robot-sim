# Rendering the Steady Step videos on a Compute Engine VM

A throwaway VM clones the public repo at one commit, renders the SIMULATED walkthrough cuts
with headless Chrome (WebGL in SwiftShader, so no GPU is needed) in parallel chunks, checks every
file with ffprobe, writes a manifest, and **stops itself**. You copy `/var/render/out` back and
delete the VM. The VM needs no credentials and no service account.

| File | Role |
|---|---|
| `startup.sh` | VM startup script: installs ffmpeg, fonts, Node 22, Google Chrome; clones the commit; renders stills then cuts; writes `DONE` or `FAILED` and a manifest; shuts down. Idempotent. Log: `/var/log/render.log`. |
| `render_parallel.mjs` | Splits each cut into chunks of at most 150 frames and renders them with `video/render.mjs --frames a-b`, one fresh browser per chunk, in a pool of `workers` processes. Failed chunks are retried up to 3 times. The parts are joined with the ffmpeg concat demuxer (`-c copy`, no re-encode) and each joined file is checked for frame count, 1920x1080, 30/1 and h264. It also renders stills and writes the `.srt` files (`video/make_srt.mjs`) and the manifest. It changes nothing in `video/`. |

Encoding is the same as `video/render.mjs`: JPEG frames into ffmpeg, libx264, yuv420p, 30 fps, `+faststart`.
**CRF:** `video/README.md` says 18, but `render.mjs` defaults to 20, and the earlier local renders used 20.
The VM passes `--crf 18` unless you set the metadata key `crf=20`.

## Metadata keys (instance attributes)

| Key | Required | Example | Meaning |
|---|---|---|---|
| `repo_url` | yes | `<REPO_URL>` | https clone URL of the public repo (`git remote get-url origin`); credentials in the URL are rejected |
| `commit` | yes | `<COMMIT>` | full 40-character SHA, which must already be pushed |
| `cuts` | no (`60+hero`) | `60+hero` | cuts to render; separate with `+` (not `,`, which gcloud splits on); `none` = stills only |
| `stills` | no | `60:900+hero:2400` | `cut:frame` PNG check stills, rendered **before** the cuts into `out/stills/` |
| `workers` | no (`auto`) | `8` | parallel Chrome workers; `auto` = min(vCPUs/4, RAM GiB/3) |
| `crf`, `preset` | no (`18`, `medium`) | `20` | x264 settings |
| `stay_up_minutes` | no (`0`) | `30` | after the run, stop in N minutes instead of at once (time to copy without restarting) |
| `keep_up_minutes` | no (`120`) | `60` | on a later boot that finds `DONE`/`FAILED`, stay up N minutes for copying, then stop |
| `puppeteer_version` | no (`25.16.0`) | | used only while `video/` has no lockfile; puppeteer-core 25 needs Node >= 22.12, so Node 22 is installed |
| `render_parallel` | no | (file) | contents of `render_parallel.mjs` via `--metadata-from-file`; used instead of the copy in the repo, so the commit does not need `scripts/gcp/` |

## Operator sequence

Replace `<PROJECT>`, `<ZONE>` (e.g. a zone in your nearest region), `<REGION>` (the zone's region),
`<REPO_URL>` and `<COMMIT>`. Each command is one line and works the same in PowerShell and bash; keep
the double quotes. Run from the repo root (the `--metadata-from-file` paths are relative).

### 1. Read-only pre-checks

```
gcloud config list
gcloud services list --enabled --filter="config.name=compute.googleapis.com"
gcloud compute instances list --project=<PROJECT>
gcloud compute regions describe <REGION> --project=<PROJECT> --flatten="quotas[]" --filter="quotas.metric~CPUS" --format="table(quotas.metric,quotas.limit,quotas.usage)"
git fetch origin
git branch -r --contains <COMMIT>
git ls-files -c -o --eol scripts/gcp
```

- The services line must list `compute.googleapis.com`. If the output is empty, the Compute API is off; enabling it is the operator's decision.
- The instances list shows what is already running; note it, so you only ever delete your own VM.
- The quota must allow 32 vCPUs. Check `CPUS` and `C2D_CPUS`, or `E2_CPUS` for e2. For Spot, check `PREEMPTIBLE_CPUS` if it is listed.
- `git branch -r --contains <COMMIT>` must print a remote branch, which shows the commit is pushed.
   - The commit must contain everything the page loads: `viewer/`, `video/` and their data.
   - The local `startup.sh` and `render_parallel.mjs` are uploaded from your working copy, so they do not need to be committed.
- `git ls-files -c -o --eol` must show `w/lf` for `startup.sh`. A CRLF `startup.sh` fails on Linux, and `.gitattributes` already forces LF.

### 2. Create the VM

```
gcloud compute instances create steady-step-render --project=<PROJECT> --zone=<ZONE> --machine-type=c2d-highcpu-32 --image-family=debian-12 --image-project=debian-cloud --boot-disk-size=30GB --boot-disk-type=pd-balanced --no-service-account --no-scopes --max-run-duration=3h --instance-termination-action=STOP --metadata-from-file="startup-script=scripts/gcp/startup.sh,render_parallel=scripts/gcp/render_parallel.mjs" --metadata="repo_url=<REPO_URL>,commit=<COMMIT>,cuts=60+hero,stills=60:900+hero:2400,workers=8"
```

- **Machine:** `c2d-highcpu-32` (32 vCPU AMD EPYC, 64 GB).
  - SwiftShader is a CPU rasterizer with SIMD and JIT code, so fast cores matter. Each worker is one Chrome (renderer + SwiftShader GPU process) plus one libx264 encoder, and both use several threads, so about 4 vCPUs per worker is a sensible start.
  - 64 GB leaves room for 8 to 10 workers at about 2 to 3 GB each.
  - `e2-highcpu-32` (32 GB) is about 30 % cheaper but slower per core and tighter on memory; use `workers=6` to 8 there.
  - Do not use Arm machine types (t2a, c4a): Google Chrome has no arm64 `.deb`.
- **Spot (optional):** add `--provisioning-model=SPOT`. That costs roughly 60 to 80 % less.
  - A preempted VM stops (the termination action is STOP).
  - `gcloud compute instances start ...` resumes it: chunks already verified are kept, and the boot is logged as "interrupted", not FAILED.
- **Safety net:** `--max-run-duration=3h --instance-termination-action=STOP` stops the VM 3 h after it starts even if the script hangs. The expected run is well under 1 h.
  - The VM also stops itself when done: `shutdown -h now`, or after `stay_up_minutes`.
  - A stopped VM bills only its 30 GB disk.
- **No service account, no scopes:** the VM only needs the metadata server (no credentials) and outbound internet for apt, nodejs.org, dl.google.com and github.com.
  - The default network gives it an ephemeral external IP.
  - If an org policy forbids external IPs, it needs Cloud NAT.
- **Lists inside a metadata value use `+`,** because gcloud splits `--metadata` on commas.

### 3. Watch progress

```
gcloud compute instances describe steady-step-render --project=<PROJECT> --zone=<ZONE> --format="value(status)"
gcloud compute instances get-serial-port-output steady-step-render --project=<PROJECT> --zone=<ZONE>
gcloud compute ssh steady-step-render --project=<PROJECT> --zone=<ZONE> --command="cat /var/render/out/status.txt; tail -n 30 /var/log/render.log"
```

- The status goes `RUNNING` → `TERMINATED` (stopped) when the render ends.
- The serial output shows the startup-script lines: phases, `fc-match` results, `webgl renderer: ...`, and one line per chunk with fps per worker, overall fps and ETA.
- If SSH is blocked by the firewall, add `--tunnel-through-iap` (that needs an IAP firewall rule), or use the serial output alone.
- Phases in `status.txt`: validate, packages, node, chrome, user, checkout, npm, fonts, stills, render, manifest, done.
- **Check the stills first.** They are rendered before the cuts, so you can copy `out/stills/` while the cuts run (see the fonts note below).

### 4. Copy the outputs back

The VM stops itself when it finishes, and `scp` needs it running. Start it again: the startup script finds `DONE` (or `FAILED`), renders nothing, and stays up for `keep_up_minutes` (120) before it stops again.

```
gcloud compute instances start steady-step-render --project=<PROJECT> --zone=<ZONE>
gcloud compute scp --recurse steady-step-render:/var/render/out ./video/out/gcp --project=<PROJECT> --zone=<ZONE>
```

- If `video/out/gcp` already exists, the files land in `video/out/gcp/out/`.
- `video/out/` is git-ignored.
- To skip the restart, create the VM with `stay_up_minutes=30` in `--metadata` and copy as soon as `status.txt` says `done`.

What comes back:
- `cut_60s.mp4`, `hero_2m30.mp4`, and `cut_<name>.mp4` for any other cut
- `cut_60s.srt` and `hero_2m30.srt`
- `stills/*.png`
- `DONE` or `FAILED` (with the tail of the log)
- `manifest.txt` and `manifest.json`: every file with its size, plus ffprobe width, height, r_frame_rate, duration, nb_frames and packet count; also the commit, the Chrome/Node/ffmpeg versions, the WebGL renderer string and the `fc-match` font results
- `render_info.json`
- `render.log` and `logs/` (one log per chunk)

### 5. Delete the VM and confirm

```
gcloud compute instances delete steady-step-render --project=<PROJECT> --zone=<ZONE> --quiet
gcloud compute instances list --project=<PROJECT>
gcloud compute disks list --project=<PROJECT>
```

- The boot disk is deleted with the VM (auto-delete is the default).
- The last two lists must no longer show `steady-step-render`.

## Expected wall time and cost (estimates)

**Not measured on a VM yet.** The assumptions are below.

**How a frame is made.**
1. `render.mjs` calls `window.renderFrame(i)`: the three.js scene plus the 2D overlay, at 1920x1080.
2. It takes a CDP JPEG screenshot (quality 92).
3. It pipes that into libx264 (preset medium).

The earlier local chunked renders ran about 2 to 9 fps in one process with hardware WebGL (300-frame chunks took 33 to 140 s). SwiftShader on the CPU is much slower per frame.

**Assumption:** 0.5 to 2 fps per worker, with 8 workers on c2d-highcpu-32. That gives about 4 to 16 fps overall.

| Step | Frames | Estimate |
|---|---|---|
| Setup (apt, Node, Chrome, clone, npm) | | 3 to 5 min |
| Stills (2, in parallel) | 2 | about 1 min |
| `60` cut | 1800 | 2 to 8 min |
| `hero` cut | 4500 | 5 to 19 min |
| Concat, ffprobe checks, manifest | | under 1 min |
| **Total for both cuts** | 6300 | **about 12 to 35 min** |

- Both cuts share one chunk pool of 42 chunks, so the workers stay busy.
- Starting a browser per chunk adds about 5 to 15 s per chunk.
- The real rate is in the first chunk lines of the log (`fps/worker`, `ETA`). Extrapolate from those. If the new video's scenes are heavier, the time grows in proportion.
- If the overall fps is low and CPU is not saturated, raise `workers`. If memory runs short (chunks die or time out), lower it.

**Approximate on-demand price.** These are rough us-central1 list prices; they vary by region and change over time, so check the pricing page or calculator.

| Machine | On-demand per hour | Spot per hour |
|---|---|---|
| c2d-highcpu-32 | about $1.1 to 1.3 | about $0.2 to 0.5 |
| e2-highcpu-32 | about $0.8 | about $0.25 |

- The 30 GB pd-balanced disk costs about $3 a month, prorated, which is cents for one run.
- One full run of both cuts on c2d-highcpu-32 should cost **well under $2** on demand. That includes the restart for copying, if you delete promptly.

## Fonts on Linux

`video/video.js` uses these stacks:
- text: `Bahnschrift, "Segoe UI", system-ui, sans-serif`
- numbers and labels: `Bahnschrift, Consolas, "Cascadia Mono", monospace`

None of Bahnschrift, Segoe UI, Consolas or Cascadia Mono exist on Debian or Ubuntu, and they must not be copied there (Microsoft licence). The VM installs `fonts-dejavu`, `fonts-noto-core` and `fonts-liberation`.

- **Text** falls through to `system-ui`, which is fontconfig's default sans: **DejaVu Sans** or **Noto Sans**, depending on the image's fontconfig.
- **Labels** fall to `monospace`: **DejaVu Sans Mono**, or Liberation Mono.

The exact match is logged (`fc-match` lines in `render.log` and `manifest.json`). Both fallbacks are wider than Bahnschrift, a semi-condensed DIN face, and the monospace one much more so. Captions, panel labels and right-aligned numbers will run wider than in the Windows renders.

**Inspect the stills for overflow or clipping before relying on the full render.** If the layout breaks, the page's font stack would have to name a font available on Linux, which is a change in `video/video.js`.

## Adding a cut later

`render_parallel.mjs` takes any cut listed in `video/storyboard.json` and computes `frames = round(duration * fps)`.

`video/video.js` and `video/render.mjs` currently map any unknown `?cut=` to `60`. A new cut also has to be added there, and in `video/make_srt.mjs` (its `.srt` names) and `captions.json`. Until then `render_parallel.mjs` stops with a clear error on the first chunk, rather than rendering the wrong cut. Unknown cuts are written as `cut_<name>.mp4`.

## If it fails

- Read `out/FAILED`. It holds the phase, the exit code and the last 60 log lines. The same text is on the serial output.
- For a chunk failure, read `out/logs/<cut>_<range>.log`.
- **Interrupted, not failed:** if the VM stopped with neither `DONE` nor `FAILED`, it was stopped from outside: Spot preemption, the 3 h `max-run-duration`, or a manual stop. `status.txt` then says `interrupted`.
   - `instances start` resumes the render. It does not sit idle for copying.
   - Watch `status.txt` until it says `done`, then copy. You can also `scp` while it runs.
   - If the 3 h limit was the cause, the render is far slower than estimated: read the chunk lines before restarting.
- A VM that has `FAILED` never renders again on reboot.
   - To retry, delete it and create it again (cheap).
   - Or, over SSH: `sudo rm /var/render/out/FAILED && sudo google_metadata_script_runner startup`. This resumes and keeps the verified chunks.
