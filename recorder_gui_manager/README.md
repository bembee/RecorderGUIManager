# Home Assistant App: Recorder GUI Manager [![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/J2T723F0R2)

![Supports aarch64 Architecture](https://img.shields.io/badge/aarch64-yes-green.svg)
![Supports amd64 Architecture](https://img.shields.io/badge/amd64-yes-green.svg)
![Ingress](https://img.shields.io/badge/Ingress-yes-blue.svg)

**GUI editor for Home Assistant Recorder.**

Recorder GUI Manager provides a clean, responsive web interface inside Home Assistant to inspect which devices and entities are bloating your database, manage exclusion rules in `recorder_manager.yaml`, and purge unnecessary historical records.

---

## Why Recorder GUI Manager?

By default, Home Assistant records every state and attribute change for almost every entity into `home-assistant_v2.db`. High-frequency sensors (such as power meters, Wi-Fi signal strength, uptime counters, or diagnostic entities) can generate hundreds of thousands of rows, slowing down backups and wearing out SD cards or SSDs.

Recorder GUI Manager solves this without manual YAML editing:

- **Identify Top Spammers Immediately:** View exact record counts, estimated write rates (`~X/h`, `~X/d`), estimated disk usage with byte-based percentage share (`%`), last recorded state change timestamps, and reclaimable SQLite space per entity and grouped by device.
- **Quick Filters & Fast Bulk Selection:** Use one-click filters (**Top 10**, **> 10k**, **Orphaned / Disabled**) and hold **`Shift + Click`** to select contiguous ranges of entities for batch purging.
- **Point-and-Click Exclusions:** Exclude (or allowlist) single entities, an entire device with one click, whole domains (`sensor`, `automation`, etc.), event types, or wildcard patterns (`sensor.*_rssi`) with live match counts.
- **Two-Step Save with Diff Preview & Undo:** Review exact line-by-line `+` / `-` changes before saving to `recorder_manager.yaml`, or discard unsaved edits instantly with **Undo All**.
- **Automatic or Manual Setup Mode:** Choose **Automatic setup** (creates a backup, migrates existing rules, and links `configuration.yaml`) or **Manual mode** (leaves `configuration.yaml` completely untouched — even on uninstall).
- **Backup Restore, Export & Import:** Create manual `.manual.bak` snapshots, restore timestamped `configuration.yaml` backups, and export or import `recorder_manager.yaml` directly from the UI.
- **Recorder Performance Settings:** Adjust `purge_keep_days`, `commit_interval`, `auto_purge`, and `auto_repack`, and trigger `Database Repack` directly from the interface.
- **Configuration Drift Protection:** Detects if another integration or manual edit adds a new `recorder:` section to `configuration.yaml` and offers one-click import and merge.
- **Non-Destructive Setup & Clean Uninstall:** Automatically backs up `configuration.yaml`, migrates any existing `recorder:` block, and includes a one-click **Uninstall App** cleanup tool that restores your original configuration.
- **Zero Background Resource Usage:** Because rules are saved to `recorder_manager.yaml` and read natively by Home Assistant Core, the app does not need to run continuously. It enters **Sleep mode** automatically after 10 minutes of inactivity (or immediately via **`⋯` → Sleep mode**), consuming **0% CPU and 0 MB RAM** until you open it again.
- **Dark & Light Theme + Multi-Language UI:** Available in English and Hungarian out of the box, with automatic browser preference persistence and easy JSON localization support.

---

## Quick Start

1. **Install** the app and click **Start** (auto-boot is intentionally disabled so it only runs when needed).
2. Click **Open Web UI**.
3. On first launch, choose between **Automatic setup** (backs up and links `configuration.yaml`) or **Manual mode** (leaves `configuration.yaml` completely untouched).
4. Expand **Rules & Settings** to configure globs, domains, events, or retention settings—or select entities/devices directly in the list below—then click **Save** to review the diff and confirm.
5. **Restart Home Assistant** so Core loads the updated `recorder_manager.yaml` rules.
6. Open **`⋯` → Sleep mode** (or simply close the tab and wait 10 minutes) to shut down the container until your next edit.

---

## Documentation

Please check the **Documentation** tab (`DOCS.md`) for full details on file structure, manual vs. automatic mode, backups & export/import, database compatibility, custom languages, and restoring your configuration before uninstalling.