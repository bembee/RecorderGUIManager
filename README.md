# Recorder GUI Manager [![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/J2T723F0R2)

**Recorder GUI Manager** is a visual management tool for the Home Assistant recorder integration to reduce database size, minimize SD card / SSD disk wear, and purge unnecessary entity history safely.

## Features

A web-based management interface integrated directly into Home Assistant via Ingress:

- **Database & Disk Usage Analytics:** Inspect exact SQLite record counts, estimated disk space with byte-based percentage share (`%`) per entity and per device, last recorded state change timestamps (`last_updated_ts`), separate WAL (`home-assistant_v2.db-wal`) size reporting, and reclaimable space hints after purges.
- **Quick Filters, Device & Flat Views:** Filter instantly with **Top 10**, **> 10k**, and **Orphaned / Disabled** buttons. Browse entities grouped by device (with one-click whole-device exclusion/inclusion) or switch to a flat list.
- **Wildcard, Domain & Event Rules:** Manage `entity_globs` with live entity match counts, validation warnings, and a dry-run match list, plus domain-level and event-type rules in both Blocklist (`exclude:`) and Allowlist (`include:`) modes.
- **Two-Step Save with Diff Preview & Undo:** Review line-by-line `+` / `-` changes before saving to `recorder_manager.yaml`, and revert unsaved edits with **Undo All**.
- **Automatic & Manual Setup Modes:** Choose **Automatic setup** (creates `.initial.bak`, migrates existing `recorder:` rules, and links `configuration.yaml`) or **Manual mode** (leaves `configuration.yaml` completely untouched during setup and uninstall).
- **Recorder Tuning:** Configure `purge_keep_days`, `commit_interval`, `auto_purge`, and `auto_repack` directly from the collapsible **Rules & Settings** panel.
- **Single & Bulk History Purge + Repack:** Select contiguous ranges with `Shift + Click` to delete historical records (`recorder.purge_entities`), and run **Database Repack** (`recorder.purge` with `repack: true`) to reclaim disk space.
- **Backup Restore, Export & Import:** Create manual `.manual.bak` snapshots, restore timestamped `configuration.yaml` backups, and download or upload `recorder_manager.yaml` with one click.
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
> This tool can modify `configuration.yaml` in **Automatic setup** mode (after creating an automatic backup), or leave it completely untouched in **Manual mode**. It can also permanently delete historical database records via Home Assistant's `recorder.purge_entities` service. This app is provided "as is" without warranty of any kind — always verify your exclusions and purge settings before applying changes.