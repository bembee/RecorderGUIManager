# 1.2.0

## Added

- **Redesigned interface**
- **Write rate estimate:** Displays each entity's estimated average write frequency (`~X/h`, `~X/d`, or `<1/d`) directly beneath its record count based on `first_updated_ts` and `last_updated_ts`.
- **Top 8 Domain storage breakdown bar:** Shows the largest domains by estimated byte share as clickable pills above the entity list to quickly filter by domain.
- **Clickable glob match counts:** Clicking the match count on any saved `entity_globs` chip now opens the dry-run list of matching entities.
- **Last refreshed timestamp:** Displays when database statistics were last loaded in the top header stats bar.
- **Scroll-to-top button:** Added a floating button in the bottom-right corner when scrolling down long entity lists.

# 1.1.0

## Added

- **Manual setup mode:** Choose between *Automatic setup* (with `.initial.bak` backup and migration) and *Manual mode* on first run. In manual mode, `configuration.yaml` is never modified.
- **Byte-based disk share (`%`):** Displays each entity's estimated share of total database size next to its size.
- **Last updated timestamp:** Shows the last recorded state change from SQLite directly under each entity ID.
- **Two-step save with diff preview:** Clicking `Save *` opens a line-by-line diff preview highlighting added (`+`) and removed (`-`) lines before writing changes, along with an **Undo All** button for unsaved edits.
- **Manual backup creation:** Added a *Create backup now* button in the Backups modal (`.manual.bak`).
- **Live glob validation & dry-run:** Real-time warnings for common pattern issues (spaces, missing dot, unknown domain) and a *Show matches* dry-run modal.
- **Quick filters:** Added one-click filter buttons and extended filter status counters.
