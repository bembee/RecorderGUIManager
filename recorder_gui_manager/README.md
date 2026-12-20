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

- **Identify Top Spammers Immediately:** View exact record counts, estimated disk usage (including deduplicated `state_attributes`), and reclaimable SQLite space per entity and grouped by device.
- **Point-and-Click Exclusions:** Exclude (or allowlist) single entities, an entire device with one click, whole domains (`sensor`, `automation`, etc.), event types, or wildcard patterns (`sensor.*_rssi`) with live match counts.
- **Clean, Single-Page Interface:** Minimal top header with a `⋯` tools menu and a collapsible **Rules & Settings** panel so you can stay focused on your entity list.
- **Fast Bulk Selection (`Shift + Click`):** Select contiguous ranges of entities with `Shift + Click` to purge history (and optionally exclude them) in a single batch.
- **Backup Restore, Export & Import:** Download or upload `recorder_manager.yaml` with one click, and browse or restore timestamped `configuration.yaml` backups directly from the UI.
- **Recorder Performance Settings:** Adjust `purge_keep_days`, `commit_interval`, `auto_purge`, and `auto_repack`, and trigger `Database Repack` directly from the interface.
- **Configuration Drift Protection:** Detects if another integration or manual edit adds a new `recorder:` section to `configuration.yaml` and offers one-click import and merge.
- **Non-Destructive Setup & Clean Uninstall:** Automatically backs up `configuration.yaml`, migrates any existing `recorder:` block, and includes a one-click **Uninstall App** cleanup tool that restores your original configuration.
- **Zero Background Resource Usage:** Because rules are saved to `recorder_manager.yaml` and read natively by Home Assistant Core, the app does not need to run continuously. It enters **Sleep mode** automatically after 10 minutes of inactivity (or immediately via **`⋯` → Sleep mode**), consuming **0% CPU and 0 MB RAM** until you open it again.
- **Dark & Light Theme + Multi-Language UI:** Available in English and Hungarian out of the box, with automatic browser preference persistence and easy JSON localization support.

---

## Quick Start

1. **Install** the app and click **Start** (auto-boot is intentionally disabled so it only runs when needed).
2. Click **Open Web UI**.
3. On first launch, review the safety notice and click **I understand, initialize setup** to back up `configuration.yaml` and link `recorder_manager.yaml`.
4. Expand **Rules & Settings** to configure globs, domains, events, or retention settings—or select entities/devices directly in the list below—then click **Save**.
5. **Restart Home Assistant** so Core loads the updated `recorder_manager.yaml` rules.
6. Open **`⋯` → Sleep mode** (or simply close the tab and wait 10 minutes) to shut down the container until your next edit.

---

## Documentation

Please check the **Documentation** tab (`DOCS.md`) for full details on file structure, backups & export/import, database compatibility, custom languages, and restoring your configuration before uninstalling.