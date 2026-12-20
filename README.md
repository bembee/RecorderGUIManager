# Recorder GUI Manager [![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/J2T723F0R2)

**Recorder GUI Manager** is a visual management tool for the Home Assistant recorder integration to reduce database size, minimize SD card / SSD disk wear, and purge unnecessary entity history safely.

## Features

A web-based management interface integrated directly into Home Assistant via Ingress:

- **Database & Disk Usage Analytics:** Inspect exact SQLite record counts, estimated disk space per entity and per device, separate WAL (`home-assistant_v2.db-wal`) size reporting, and reclaimable space hints after purges.
- **Device & Flat Views:** Browse entities grouped by device (with one-click whole-device exclusion/inclusion) or switch to a flat list.
- **Wildcard, Domain & Event Rules:** Manage `entity_globs` with live entity match previews while typing, plus domain-level and event-type rules in both Blocklist (`exclude:`) and Allowlist (`include:`) modes.
- **Recorder Tuning:** Configure `purge_keep_days`, `commit_interval`, `auto_purge`, and `auto_repack` directly from the collapsible **Rules & Settings** panel.
- **Single & Bulk History Purge + Repack:** Select contiguous ranges with `Shift + Click` to delete historical records (`recorder.purge_entities`), and run **Database Repack** (`recorder.purge` with `repack: true`) to reclaim disk space.
- **Backup Restore, Export & Import:** Download or upload `recorder_manager.yaml` with one click, and browse or restore timestamped `configuration.yaml` backups directly from the UI.
- **Orphaned Entity Detection:** Identify and clean up stale database records left behind by deleted entities.
- **Safe YAML Management & Drift Protection:** Stores rules in `recorder_manager.yaml` (`recorder: !include recorder_manager.yaml`), creates an automatic backup of `configuration.yaml`, detects configuration drift, validates configuration before restarting Home Assistant, and supports clean one-click reversion before uninstalling.
- **Zero-Idle Resource Usage:** Automatically enters sleep mode after inactivity (default: 10 minutes) or manually via **`⋯` → Sleep mode**, consuming 0% CPU and RAM when closed.
- **Dark & Light Theme + Multi-Language UI:** Available in English and Hungarian out of the box, with automatic preference persistence and easy JSON localization support.

## Installation

### Option A: One-Click Install

Click the button below to automatically add this repository to your Home Assistant:

[![Open your Home Assistant instance and show the add app repository dialog with a specific repository URL pre-filled.](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fbembee%2FRecorderGUIManager)

1. Scroll down (or refresh), and look for **Recorder GUI Manager** in the store.
2. Install and start the app!

### Option B: Manual Install

1. Open Home Assistant and navigate to **Settings** -> **Apps**.
2. Click the **Install app** button in the bottom right.
3. Click the three dots (menu) in the top right corner and select **Repositories**.
4. Paste `https://github.com/bembee/RecorderGUIManager` and click **Add**.
5. Close the dialog, refresh, scroll down and look for **Recorder GUI Manager** in the store.
6. Install and start the app!

---

## Documentation

For detailed setup instructions, configuration details, and uninstall/revert steps, see the [Recorder GUI Manager Documentation](./recorder_gui_manager/DOCS.md).

---

## Disclaimer

> [!WARNING]
> This tool modifies `configuration.yaml` (after creating an automatic backup) and can permanently delete historical database records via Home Assistant's `recorder.purge_entities` service. Always verify your exclusions and purge settings before applying changes.