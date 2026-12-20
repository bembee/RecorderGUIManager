# 1.1.0

## Added

- **Manual setup mode:** Choose between *Automatic setup* (with `.initial.bak` backup and migration) and *Manual mode* on first run. In manual mode, `configuration.yaml` is never modified.
- **Byte-based disk share (`%`):** Displays each entity's estimated share of total database size next to its size.
- **Last updated timestamp:** Shows the last recorded state change from SQLite directly under each entity ID.
- **Two-step save with diff preview:** Clicking `Save *` opens a line-by-line diff preview highlighting added (`+`) and removed (`-`) lines before writing changes, along with an **Undo All** button for unsaved edits.
- **Manual backup creation:** Added a *Create backup now* button in the Backups modal (`.manual.bak`).
- **Live glob validation & dry-run:** Real-time warnings for common pattern issues (spaces, missing dot, unknown domain) and a *Show matches* dry-run modal.
- **Quick filters:** Added one-click filter buttons and extended filter status counters.
