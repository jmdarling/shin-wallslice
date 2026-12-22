# Install on Unraid 7.2.3

The public image supports Linux amd64 and arm64. Community Applications listing is
pending; the supplied template supports installation now, before listing approval.
See [v1.0.0 release evidence](maintainers/v1.0.0-evidence.md) for the tested image,
scans, and the real-NAS checks that still need developer verification.

## Import and install

Enable Docker in Settings. Open the Unraid web terminal
and paste these two commands (no Git, Node.js, image build, or XML editing):

```sh
mkdir -p /boot/config/plugins/dockerMan/templates-user
curl --fail --location https://raw.githubusercontent.com/jmdarling/shin-wallslice/main/templates/shin-wallslice.xml --output /boot/config/plugins/dockerMan/templates-user/my-shin-wallslice.xml
```

Go to **Docker → Add Container**, choose **shin-wallslice** from user templates,
check the dedicated appdata path, and click **Apply**. Default host port is 8080;
change it if occupied. Container port stays 3000. Open the container's **WebUI**
(`http://YOUR_UNRAID_IP:8080/`, substituting your server's LAN address), then enable
**Autostart** on the Docker tab. Once approved for Apps, search for shin-wallslice
there and install using the same choices.

Start with 4 GiB of RAM and 4 GiB of free temporary disk. For large images, check both available NAS memory and the container memory limit. Allow room for decoded pixels, processing buffers and ZIPs. Each job stores its original, normalized PNG and current renders. Up to four jobs coexist by default (`maxJobs`), with one image or ZIP operation at a time. If slots fill, use **Start over** in unused tabs or wait for expiry. If processing runs out of resources, free scratch or output space or increase available memory before retrying.

Starting with v2.3.0, the app no longer caps wallpaper sizes or reserves disk. Remove `memoryBudgetMiB` and `temporaryStorageMiB` from mounted JSON and delete `SHIN_WALLSLICE_MEMORY_BUDGET_MIB` and `SHIN_WALLSLICE_TEMPORARY_STORAGE_MIB` from the Unraid template if present. Apply the changes and check the logs for remaining deprecation warnings. See [resource planning](../README.md#memory-storage-and-limits).

The default
writable container layer holds `/tmp/shin-wallslice`. A dedicated scratch bind mount
is optional; prepare it for UID/GID 1000 separately. Do not mount a small RAM-backed
`/tmp` without budgeting its memory. Preferences persist under `/data`; temporary images and exports expire on restart/replacement. Explicit server-saved wallpapers and originals persist when configured as below. Download or save active work first.

Use a trusted LAN: single-user shared preferences, no built-in login. Optional AI is
off. No other service container is required for ordinary processing.

## Identity and first-run permissions

The image defaults to `USER node` (1000:1000), suitable for Docker named volumes.
Unraid's template includes `--user=0:0` solely to run the image's startup initializer
on a freshly created host bind directory. It changes only the `/data` mount root
(owner 1000:1000, mode 750) and the existing `preferences.json` (mode 640), without
recursion. It rejects symbolic links and multiply linked preference files, then
`exec gosu 1000:1000` starts Node as non-root PID 1. Privileged mode is off. There
are no PUID/PGID settings. Do not override the entrypoint.

Map a dedicated application directory, never `/mnt/user`, the appdata share root,
or a directory shared with another application. Existing UID/GID 1000 preferences
remain usable without migration. Restored preference files are repaired by this
same bounded initializer. Other files and unrelated host paths are untouched.
Custom data paths require their own permissions; initialization always targets
`/data` only. `scripts/container-persistence.mjs` verifies a root-owned 0755 fresh
bind directory, PID 1 identity, named volumes, and replacement persistence.

## Advanced configuration

Ordinary installation requires no JSON mount. In **Advanced View**, the template
includes blank **AI API base URL**, **AI model**, and masked **AI token** fields.
Leave these blank with **enable AI** set to `false` for local processing. To enable
AI, fill in your real service URL ending in `/v1`, its vision model identifier, and
an optional bearer token, then set **enable AI** to `true` and Apply. No manually
added variables are needed.

Blank URL/model fields preserve JSON/default settings in image **1.0.1 or later**;
nonempty invalid values still fail startup, and enabled AI needs both URL and model.
A blank token clears any JSON token; fill in the token field if your service needs
one. Existing installations should update the image before using the new template.
Re-run the import commands above to refresh the available user template; existing
saved container templates may retain their old fields. Preserve your port/appdata
mappings and private settings when selecting the refreshed template.

Alternatively mount a pre-existing readable partial JSON file to
`/config/config.json`, Read Only. Keep secrets private. Defaults, selected JSON,
and environment precedence follow the [configuration reference](../README.md#configuration).
Unraid environment values are stored in its saved template: protect flash backups.

## Optional server output

Server saving requires **1.2.0 or later**; update an older image before enabling
it. The template keeps saving disabled by default, so no new mount is required.

Use **Add another Path, Port, Variable, Label or Device** → **Variable**:
key `SHIN_WALLSLICE_OUTPUT_DIRECTORY`, value `/data/output`, then Apply.
Alternatively supply `{"outputDirectory":"/data/output"}` through the optional
read-only partial JSON mount. `/data/output` then uses the existing persistent
appdata mapping. The non-root application creates the subdirectory on first save.

For a dedicated output share/folder, add a **Path** with container path
`/data/output`, host path such as `/mnt/user/wallpapers/shin-wallslice`, and **Read/Write**
access. Prepare only that dedicated directory for UID/GID 1000 write/traverse
permissions; for a newly created folder, an administrator can use:

```sh
install -d -o 1000 -g 1000 -m 0750 /mnt/user/wallpapers/shin-wallslice
```

Do not point it at an unrelated share root or recursively change existing files'
ownership. The initializer touches only `/data` and `preferences.json`, so a
separate output mount needs its own permissions. Keep `/data` for preferences.
The environment value is a **container path**, not the Unraid host path.

On Download choose **Save to server**. The folder checkbox selects either
`<safe-name>-<device-id>.png` or `<device-id>/<safe-name>.png`. Version 1.6.0
and later releases (introduced in v1.5.0 source builds) also save the unchanged upload at
`originals/<safe-name>.<extension>` in either layout, matching ZIP downloads
(`.jpg`, `.png`, or `.webp`). This includes embedded metadata and uses the current
wallpaper name; review originals before sharing. No additional setting or mount
is needed. Review listed
conflicts, including originals, and choose **Replace** or **Cancel** before any files are written. Saving can partially complete;
read the saved/not-saved list, fix permissions or storage capacity, and retry.
Browser downloads remain available. Keep the same output mapping when updating
or replacing the container. Back up output folders separately if outside appdata;
removing appdata also removes outputs stored inside it. Temporary cleanup and
Start over do not delete saved wallpapers or originals. See the [usage guide](../README.md#save-wallpapers-to-your-server).

[Gallery](../README.md#gallery) requires a build containing v2.2.0 or later.
Map your existing export root to the configured `outputDirectory`. UID/GID 1000
needs to list and traverse its directories and read the images. In Input, open
**More actions** (⋮) → **Gallery**, choose a device and **Scan saved wallpapers**.
Choose **Download PNG** on a card for one unchanged device file. Anyone with app
access can download it. Use the upload workflow for ZIPs. For missing sizes,
choose **Fill missing wallpapers** and review before saving.

For [Fill missing wallpapers](../README.md#fill-missing-wallpapers), use the
v2.0.0 image or later. Map the existing
export root, including `originals/` and device folders, to the configured
container path. UID/GID 1000 needs permission to list and traverse directories,
read the existing images and create files in destination folders. Save a first
wallpaper if the directory does not exist. With server output configured, open **More
actions** (⋮) in the Input header and choose **Fill missing wallpapers**.
On v2.0.0, use the button beside the heading. Choose a device and scan. Review the proposed crops before saving.
Existing targets in either layout stay untouched.

## Operate, update, and roll back

Use the container menu for logs and restart; health normally becomes `healthy`
within 30 seconds. Check in the terminal:

```sh
curl --fail http://127.0.0.1:8080/api/health
docker inspect --format '{{.State.Health.Status}}' shin-wallslice
docker logs --tail 50 shin-wallslice
```

The supplied repository tracks major alias `:2`. Existing installs on `:1` can
upgrade by changing **Repository** to `ghcr.io/jmdarling/shin-wallslice:2` and
choosing **Apply** with the same mappings. **Check for Updates**, then
**Update**, replaces the container using the saved mappings. Publication makes an
update available; it never installs an update on your server automatically.
Restart alone does not load a new image. Preserve appdata during replacement.

For pinning or rollback, edit **Repository** to
`ghcr.io/jmdarling/shin-wallslice:1.8.1` (or another verified exact release), Apply,
and retain the same `/data` mapping. Download active work and back up
`preferences.json` plus private configuration first. Restore backups while stopped.
When rolling back below 1.2.0, remove `outputDirectory` from JSON and
`SHIN_WALLSLICE_OUTPUT_DIRECTORY` from the environment. Retain output mounts;
older images leave saved PNGs intact but cannot save more.
Removing the container should retain appdata; deleting appdata removes preferences.
See [backup and removal](../README.md#back-up-and-restore).

## Actual NAS verification

The developer reports that the initial NAS test worked and all functionality
passed. This environment has no direct NAS access; use this checklist to verify
changes on **real Unraid 7.2.3**, using a dedicated appdata directory, and record results in
[verification evidence](maintainers/v1.0.0-evidence.md):

- Import template, select it, Apply with normal port/path choices; no permission repair.
- Record Unraid version, CPU architecture, date, and
  `docker inspect --format '{{json .RepoDigests}}' ghcr.io/jmdarling/shin-wallslice:2`.
- Open WebUI; health is healthy; verify non-root Node with
  `docker exec shin-wallslice sh -c 'sed -n "/^Uid:/p" /proc/1/status'` (1000).
- Upload a still PNG/JPEG/WebP, adjust framing, render, download a PNG and ZIP.
  Check each device's dimensions and matching archive contents.
- Enable OLEDify and choose an anchor/threshold, then restart. Preferences return;
  temporary images do not.
- Replace/update the container retaining the same appdata. Preferences still return.
- Try another host port, autostart, exact-version pinning, and rollback when a prior
  compatible public version exists. Confirm saved appdata survives.

Record failures and observations; container simulation does not count as this test.

For v1.2.0, also save both layouts, cancel and confirm conflicts, then replace the container retaining the output mapping and verify the PNG files remain. For builds containing v1.5.0, also compare ZIP/server originals with the uploaded bytes and verify they remain after replacement.

## Automatic OLEDify (v1.3.0 source builds and later releases)

No AI setup is required for local automatic defaults. To tune them, add Variables
in Unraid: `SHIN_WALLSLICE_OLED_MINIMUM_DARK_PERCENTAGE` (default 15, finite
0–100 percentage points, fractions allowed), `SHIN_WALLSLICE_OLED_NEAR_BLACK_CUTOFF`
(default 32, integer 0–255), and `SHIN_WALLSLICE_OLED_MAX_VISION_REQUESTS`
(default 8, integer 1–8). Alternatively mount partial read-only JSON with
`oledMinimumDarkPercentage`, `oledNearBlackCutoff`, and `oledMaxVisionRequests`.
Apply/restart after changes. Remove these JSON keys when rolling back below 1.3.0.

Only candidates submit the additional bounded original/trial comparisons when AI
is enabled, increasing provider cost and latency. The provider must accept two
images in one request. Local cutoff 16 stays usable while pending or failed;
manual edits protect both settings. A new upload resets OLEDify defaults even
when old enable/threshold preferences are retained. See the
[comparison preparation and limits](../README.md#what-leaves-your-server).
