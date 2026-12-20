# Recorder GUI Manager – Documentation

**Recorder GUI Manager** provides a visual interface inside Home Assistant (via Ingress) to manage what the `recorder` integration stores in your database and to remove unwanted historical data safely.

All rules are written cleanly to `recorder_manager.yaml` inside your Home Assistant configuration directory (`/homeassistant` or `/config`) and linked into `configuration.yaml` via:

```yaml
recorder: !include recorder_manager.yaml
```

---

## Table of Contents

- [Overview & How It Works](#overview--how-it-works)
- [First-Run Setup, Migration & Backups](#first-run-setup-migration--backups)
- [Top Header Controls](#top-header-controls)
- [Using the Web Interface](#using-the-web-interface)
  - [Collapsible Rules & Settings Panel](#collapsible-rules--settings-panel)
    - [Wildcard Patterns (`entity_globs`)](#wildcard-patterns-entity_globs)
    - [Domains & Event Types](#domains--event-types)
    - [Recorder Settings & Maintenance](#recorder-settings--maintenance)
  - [Searching, Filtering & Views](#searching-filtering--views)
  - [Purging Entity History & Repacking](#purging-entity-history--repacking)
- [Backup Restore, Export & Import](#backup-restore-export--import)
- [Configuration Drift Detection](#configuration-drift-detection)
- [Sleep Mode & Resource Usage](#sleep-mode--resource-usage)
- [Database Compatibility](#database-compatibility)
- [Adding Custom Languages](#adding-custom-languages)
- [Uninstalling & Reverting Changes](#uninstalling--reverting-changes)
- [Troubleshooting](#troubleshooting)

---

## Overview & How It Works

1. **Read-Only Inspection:** When opened, the backend reads `.storage/core.device_registry`, `.storage/core.entity_registry`, live entity states via the Supervisor API, and `home-assistant_v2.db` (in strict `?mode=ro` read-only mode) to calculate per-entity record counts, estimated disk usage, and reclaimable free space.
2. **Dedicated YAML File:** All settings are saved to `recorder_manager.yaml` in your configuration directory (`/homeassistant` or `/config`).
3. **Include Link:** `configuration.yaml` is linked via a single line:
   ```yaml
   recorder: !include recorder_manager.yaml
   ```
4. **Native Execution:** Home Assistant Core reads `recorder_manager.yaml` directly on startup. The app container itself is not required during normal Home Assistant operation.

---

## First-Run Setup, Migration & Backups

1. Start the app and click **Open Web UI** (or open it from the Home Assistant sidebar).
2. On first launch, a safety dialog explains the setup process. Click **I understand, initialize setup** to perform the following steps:
   - **Initial Backup:** A timestamped backup of your original `configuration.yaml` is created in:
     ```text
     recorder_manager_backups/configuration.yaml.<YYYYMMDD_HHMMSS>.initial.bak
     ```
     This backup is created only once and is never overwritten or deleted by the app.
   - **Migration of Existing `recorder:` Blocks:** If `configuration.yaml` already contains a `recorder:` section (including scalar `!include` references or `!secret` tags such as `db_url: !secret recorder_db_url`), its settings and exclusion lists are imported into `recorder_manager.yaml`. Included files are read recursively only from the Home Assistant config directory. Missing or out-of-directory files, include-directory tags, and recursive YAML aliases stop migration without commenting out the original block.
     ```yaml
     # [Recorder GUI Manager] recorder:
     ```
   - **Include Registration:** `recorder: !include recorder_manager.yaml` is appended to `configuration.yaml`.

---

## Top Header Controls

The top header keeps everyday actions front and center while organizing secondary tools under the **`⋯` (More actions)** menu:

- **Stats Bar:** Displays the total number of tracked/stored entities, current SQLite database size (plus `home-assistant_v2.db-wal` size whenever an active WAL file is present), total state records, and an estimated **reclaimable space** hint (`~X MB reclaimable`) when fragmented free pages exceed `0.5 MB`.
- **Refresh:** Reloads entity registry data, live states, and SQLite statistics.
- **Save / Save \*:** Writes your changes to `recorder_manager.yaml`. Highlights in orange whenever there are unsaved changes.
- **Restart HA:** Validates your Home Assistant configuration first; if valid, restarts Home Assistant so new exclusion rules take effect. If a configuration error is detected, the restart is aborted and the exact error message is shown.
- **`⋯` (More actions) Menu:**
  - **YAML preview:** Displays the exact generated `recorder_manager.yaml` output at any time.
  - **Export:** Downloads your current `recorder_manager.yaml` file.
  - **Import:** Uploads a `.yaml` / `.yml` file to replace your managed recorder rules.
  - **Backups:** Opens the backup manager to inspect and restore `.bak` files from `recorder_manager_backups/`.
  - **Theme Toggle & Language Selector:** Switch between Light / Dark mode and supported languages (`English`, `Hungarian`, or any custom locale).
  - **Sleep mode:** Stops the app container immediately so it consumes 0% CPU and RAM until you open it again.
  - **Uninstall App:** Restores `configuration.yaml` to its original state so you can safely uninstall the app (see [Uninstalling & Reverting Changes](#uninstalling--reverting-changes)).

---

## Using the Web Interface

### Collapsible Rules & Settings Panel

Directly below the header, the **Rules & Settings** accordion keeps your screen clean and focused on the entity list by default. Click the bar to expand it into a 3-column layout (your open/closed preference is remembered in the browser).

#### Wildcard Patterns (`entity_globs`)

Use glob patterns to exclude (or include, in Allowlist mode) groups of entities sharing a naming pattern:

- `*` matches any sequence of characters (e.g., `sensor.*_rssi`, `sensor.esp_*_uptime`).
- `?` matches any single character (e.g., `sensor.room_?_battery`).

While typing into the input field, a live counter shows how many existing entities match the pattern. Each saved pattern chip displays its current match count and can be removed by clicking `×`.

You can also switch between **Blocklist (`exclude:`)** and **Allowlist (`include:`)** modes using the toggle button in this column.

> **Allowlist (`include:`) Mode:** When `include:` rules are active, a warning banner notifies you that Home Assistant will only record entities matching your `include:` list.

#### Domains & Event Types

- **Domains (`domains`):** Exclude or include all entities belonging to an entire domain (for example `automation`, `script`, `scene`, or `camera`).
- **Event Types (`event_types`):** Filter high-volume internal Home Assistant events (e.g., `call_service`, `automation_triggered`, `state_changed`).

#### Recorder Settings & Maintenance

- **Purge keep days (`purge_keep_days`):** Number of days of history Home Assistant keeps during automatic purges (`1–3650`, default: `10`).
- **Commit interval (`commit_interval`):** Seconds between database commits (e.g., `10` reduces SD card / SSD write wear compared to the default `5` seconds).
- **Auto purge / Auto repack:** Toggle Home Assistant's scheduled daily purge and repack tasks.
- **Database Repack:** Runs `recorder.purge` with `repack: true` in the background to compact `home-assistant_v2.db` and reclaim free disk space after purging history.
- **Backups:** Quick shortcut to open the backup restore modal.

---

### Searching, Filtering & Views

- **Search:** Filter simultaneously by friendly name, `entity_id`, or parent device name.
- **Domain filter:** Narrow the list to a single domain (e.g., `sensor`, `binary_sensor`).
- **Recording status:**
  - *All statuses*
  - *Recorded only*
  - *Excluded / Not recorded* (direct + glob + domain)
  - *Directly configured (entities)*
  - *Disabled entities only*
  - *Unavailable entities only*
  - *Orphaned / Deleted entities only* – shows entities that still have records in the SQLite database even though they have been removed from Home Assistant.
- **Sort by:** Sort by *ABC order (Device & Entity)*, *DB records (descending)*, or *Entity ID (ABC)*.
- **View mode:**
  - **Grouped by device:** Collapsible device cards showing aggregated record counts, estimated disk size, and an **Exclude whole device / Include whole device** button. Entities without a parent device (helpers, templates, groups) appear under *Entities without device (Helpers / Templates)*.
  - **Flat list:** Displays all matching entities in a single ranked table to immediately spot the biggest database contributors.

Clicking any entity's friendly name opens its native Home Assistant **History** view in a new browser tab.

---

### Purging Entity History & Repacking

Excluding an entity stops **future** state changes from being recorded, while existing rows remain in the database until purged.

> **Warning:** Purging history permanently deletes recorded states from the Home Assistant database and cannot be undone.

- **Single Entity Purge:**
  1. Click **Purge** next to an entity.
  2. Optionally check **Also exclude selected entities from future recording and save YAML**.
  3. Set **Days to keep (`keep_days`)** (`0` deletes all historical records for that entity immediately).
  4. Click **Execute Purge** to call Home Assistant's `recorder.purge_entities` service.
- **Bulk Purge & `Shift + Click` Range Selection:**
  - Use the selection checkboxes in any expanded device group or in **Flat list** view to select multiple entities.
  - Hold **`Shift` + Click** to select or deselect an entire contiguous range of visible entities at once (even across different device groups).
  - Click the table header checkbox to toggle all visible rows in that scope.
  - Click **Purge selected (N)** to purge the selected batch in a single operation.
- **Reclaiming Disk Space:** Deleting rows from SQLite frees space inside the database file for future writes, though the `.db` file size on disk only shrinks after a repack. The header stats bar estimates reclaimable space using SQLite's `freelist_count * page_size`. Click **Database Repack** inside **Rules & Settings** after deleting large amounts of history to compact the database file.

---

## Backup Restore, Export & Import

- **Export:** From the **`⋯`** menu, click **Export** to download your current `recorder_manager.yaml` (useful for migrating rules to another Home Assistant instance or keeping a personal snapshot).
- **Import:** From the **`⋯`** menu, click **Import** and choose a `.yaml` / `.yml` file. The backend validates the YAML syntax and mapping structure before saving it to `recorder_manager.yaml`.
- **Restore Backups:** From the **`⋯`** menu (or the **Backups** button in **Rules & Settings**), view all `.bak` snapshots stored in `recorder_manager_backups/` along with their timestamp and file size. Before restoring any selected backup to `configuration.yaml`, the app automatically creates a `*.pre_restore.bak` snapshot of your current configuration.

---

## Configuration Drift Detection

If you or another integration later add a new `recorder:` block directly to `configuration.yaml`, Recorder GUI Manager detects the conflict on load and displays a warning banner showing the detected YAML block. Click **Import and merge** to merge those rules into `recorder_manager.yaml` and comment out the duplicate block in `configuration.yaml`.

---

## Sleep Mode & Resource Usage

- **Manual Boot (`boot: manual`):** The app does not start automatically when Home Assistant boots.
- **Automatic Inactivity Timeout:** If the web UI is closed or inactive for **10 minutes (`600` seconds)**, the app automatically stops its own container via the Supervisor API.
- **Manual Sleep Mode:** Open the **`⋯`** menu and click **Sleep mode** at any time to stop the container immediately.

While in sleep mode, the app uses **0% CPU and 0 MB RAM**, while all exclusions in `recorder_manager.yaml` continue working normally.

---

## Database Compatibility

- **SQLite (Default Home Assistant Database):** Full support — displays exact per-entity record counts, estimated disk usage (accounting for row headers, indexes, and deduplicated `state_attributes`), total database + WAL size, and reclaimable free space after purges.
- **MariaDB / PostgreSQL (`db_url`):** Exclusion rule management (`recorder_manager.yaml`) and history purging (`recorder.purge_entities`) work normally, while per-entity SQLite statistics default to `0` if no local `home-assistant_v2.db` file is present.

---

## Adding Custom Languages

Translations are loaded dynamically from `/app/static/locales/*.json`. Any new `.json` file placed in that directory automatically appears in the language selector inside the **`⋯`** menu using its `_langName` and `_locale` metadata keys (see `en.json` and `hu.json` for the complete list of keys).

---

## Uninstalling & Reverting Changes

Before removing the app from Home Assistant, use the built-in cleanup tool so `configuration.yaml` does not retain a dangling `!include recorder_manager.yaml` reference:

1. Open **Recorder GUI Manager**, click **`⋯`**, and choose **Uninstall App**.
2. Confirm **Execute App Cleanup**. This automatically:
   - Removes `recorder: !include recorder_manager.yaml` from `configuration.yaml`.
   - Uncomments any original `recorder:` lines previously prefixed with `# [Recorder GUI Manager] `.
   - Deletes `recorder_manager.yaml`.
   - Leaves `recorder_manager_backups/` untouched.
3. **Restart Home Assistant** to apply the restored `configuration.yaml`.
4. Remove the app from **Settings → Apps**.

---

## Troubleshooting

- **New exclusions are still being recorded:** Make sure you clicked **Save** and restarted Home Assistant afterward.
- **Restart aborted due to invalid configuration:** When clicking **Restart HA**, Recorder GUI Manager validates your Home Assistant configuration first. If an error dialog appears, fix the reported syntax or configuration issue before restarting.
- **Database record counts show `0`:** Verify that you are using the default SQLite database (`home-assistant_v2.db`). If you use MariaDB or PostgreSQL, statistics are not read from the external server, though exclusions and purging still function.
- **403 Forbidden when accessing the container directly:** For security, the web server restricts access exclusively to the Home Assistant Ingress proxy (`172.30.32.2`). Always open the UI through Home Assistant's **Open Web UI** button or sidebar panel.