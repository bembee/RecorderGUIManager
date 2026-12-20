import datetime
import json
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any

import yaml

MANAGED_FILENAME = "recorder_manager.yaml"
BACKUP_DIRNAME = "recorder_manager_backups"
MODE_FILENAME = ".recorder_manager_mode"
COMMENT_PREFIX = "# [Recorder GUI Manager] "
INCLUDE_LINE = "recorder: !include recorder_manager.yaml"

MANAGED_INCLUDE_RE = re.compile(
    r"^recorder\s*:\s*!include\s+['\"]?recorder_manager\.yaml['\"]?\s*(#.*)?$"
)
RECORDER_KEY_RE = re.compile(r"^recorder\s*:")
TAGGED_SCALAR_RE = re.compile(r"^![a-zA-Z0-9_-]+\s+.+$")

SCALAR_KEYS = (
    "db_url",
    "purge_keep_days",
    "commit_interval",
    "auto_purge",
    "auto_repack",
)
LIST_SUBKEYS = ("domains", "entity_globs", "entities", "event_types")


def resolve_config_dir(explicit: str | None = None) -> Path:
    if explicit:
        return Path(explicit)
    env_dir = os.environ.get("CONFIG_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    for candidate in (Path("/homeassistant"), Path("/config")):
        if (candidate / "configuration.yaml").exists():
            return candidate
    for candidate in (Path("/homeassistant"), Path("/config")):
        if candidate.is_dir():
            return candidate
    return Path("/homeassistant")


class _TaggedValue(str):
    """Preserves Home Assistant custom YAML tags such as !secret or !env_var."""


def _build_safe_tag_loader() -> type[yaml.SafeLoader]:
    class SafeTagLoader(yaml.SafeLoader):
        pass

    def _construct_undefined(loader: yaml.SafeLoader, node: yaml.Node) -> str:
        if isinstance(node, yaml.ScalarNode):
            return _TaggedValue(f"{node.tag} {loader.construct_scalar(node)}")
        return _TaggedValue(str(node.tag))

    SafeTagLoader.add_constructor(None, _construct_undefined)  # type: ignore[arg-type]
    return SafeTagLoader


SAFE_TAG_LOADER = _build_safe_tag_loader()


def _atomic_write_text(target_path: Path, content: str) -> None:
    """Writes text atomically via a temporary file in the target directory."""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{target_path.name}.",
        suffix=".tmp",
        dir=str(target_path.parent),
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(content)
        tmp_path.replace(target_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


class YAMLManager:
    def __init__(self, config_dir: str | None = None) -> None:
        self.config_dir = resolve_config_dir(config_dir)
        self.main_config_path = self.config_dir / "configuration.yaml"
        self.managed_config_path = self.config_dir / MANAGED_FILENAME
        self.backup_dir = self.config_dir / BACKUP_DIRNAME
        self.mode_path = self.backup_dir / MODE_FILENAME

    @staticmethod
    def _default_config() -> dict[str, Any]:
        return {
            "purge_keep_days": 10,
            "auto_purge": True,
            "auto_repack": True,
            "exclude": {sub: [] for sub in LIST_SUBKEYS},
            "include": {sub: [] for sub in LIST_SUBKEYS},
        }

    def normalize_config(self, raw: dict[str, Any] | None) -> dict[str, Any]:
        cfg = self._default_config()
        if not isinstance(raw, dict):
            return cfg

        if raw.get("db_url") not in (None, ""):
            cfg["db_url"] = str(raw["db_url"]).strip()

        if raw.get("purge_keep_days") not in (None, ""):
            try:
                days = int(raw["purge_keep_days"])
                cfg["purge_keep_days"] = max(1, min(3650, days))
            except (TypeError, ValueError):
                cfg["purge_keep_days"] = 10

        if raw.get("commit_interval") not in (None, ""):
            try:
                interval = int(raw["commit_interval"])
                cfg["commit_interval"] = max(0, min(3600, interval))
            except (TypeError, ValueError):
                cfg["commit_interval"] = 5

        for bool_key in ("auto_purge", "auto_repack"):
            if isinstance(raw.get(bool_key), bool):
                cfg[bool_key] = raw[bool_key]

        for section in ("exclude", "include"):
            raw_sec = raw.get(section)
            if not isinstance(raw_sec, dict):
                continue
            for sub in LIST_SUBKEYS:
                items = raw_sec.get(sub)
                if isinstance(items, list):
                    cfg[section][sub] = sorted(
                        {str(x).strip() for x in items if str(x).strip()}
                    )

        return cfg

    def load_managed_config(self) -> dict[str, Any]:
        if not self.managed_config_path.exists():
            return self._default_config()
        text = self.managed_config_path.read_text(encoding="utf-8")
        try:
            loaded = yaml.load(text, Loader=SAFE_TAG_LOADER)  # noqa: S506
        except yaml.YAMLError as exc:
            raise ValueError(
                f"Invalid YAML syntax in {MANAGED_FILENAME}: {exc}"
            ) from exc
        if loaded is None:
            return self._default_config()
        if not isinstance(loaded, dict):
            raise TypeError(f"{MANAGED_FILENAME} must contain a YAML mapping")
        return self.normalize_config(loaded)

    @staticmethod
    def _format_scalar(val: Any) -> str:
        if isinstance(val, bool):
            return "true" if val else "false"
        if isinstance(val, int):
            return str(val)
        s = str(val)
        if TAGGED_SCALAR_RE.match(s):
            return s
        return json.dumps(s, ensure_ascii=False)

    def render_clean_yaml(self, raw_cfg: dict[str, Any]) -> str:
        cfg = self.normalize_config(raw_cfg)
        header = (
            "# This file contains the configuration managed by the Recorder GUI Manager app.\n"
            "# It is referenced by the 'recorder: !include recorder_manager.yaml' line in configuration.yaml.\n\n"
        )
        lines: list[str] = []

        for key in SCALAR_KEYS:
            if key in cfg and cfg[key] not in (None, ""):
                lines.append(f"{key}: {self._format_scalar(cfg[key])}")

        for filter_key in ("exclude", "include"):
            sec = cfg.get(filter_key, {})
            sub_blocks: list[str] = []
            for sub in LIST_SUBKEYS:
                items = sec.get(sub, [])
                if items:
                    sub_blocks.append(f"  {sub}:")
                    for item in items:
                        sub_blocks.append(f"    - {self._format_scalar(item)}")
            if sub_blocks:
                lines.append(f"{filter_key}:")
                lines.extend(sub_blocks)

        body = "\n".join(lines) + "\n" if lines else "{}\n"
        return header + body

    def save_managed_config(self, raw_cfg: dict[str, Any]) -> dict[str, Any]:
        normalized = self.normalize_config(raw_cfg)
        rendered = self.render_clean_yaml(normalized)
        _atomic_write_text(self.managed_config_path, rendered)
        return {"saved": True, "config": normalized, "yaml_preview": rendered}

    def scan_main_config(self) -> dict[str, Any]:
        if not self.main_config_path.exists():
            return {"has_managed_include": False, "foreign_blocks": []}

        lines = self.main_config_path.read_text(encoding="utf-8").splitlines()
        has_managed_include = False
        foreign_blocks: list[dict[str, Any]] = []

        i = 0
        while i < len(lines):
            line = lines[i]
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                i += 1
                continue

            if RECORDER_KEY_RE.match(line):
                if MANAGED_INCLUDE_RE.match(line):
                    has_managed_include = True
                    i += 1
                    continue

                start = i
                block_lines = [line]
                i += 1
                while i < len(lines):
                    nxt = lines[i]
                    nxt_strip = nxt.strip()
                    if (
                        not nxt_strip
                        or nxt_strip.startswith("#")
                        or nxt.startswith((" ", "\t"))
                    ):
                        block_lines.append(nxt)
                        i += 1
                    else:
                        break
                while block_lines and not block_lines[-1].strip():
                    block_lines.pop()
                foreign_blocks.append(
                    {
                        "start_line": start,
                        "end_line": start + len(block_lines) - 1,
                        "raw_yaml": "\n".join(block_lines),
                    }
                )
                continue

            i += 1

        return {
            "has_managed_include": has_managed_include,
            "foreign_blocks": foreign_blocks,
        }

    def _resolve_includes(
        self,
        value: Any,
        include_stack: frozenset[Path] = frozenset(),
        object_stack: frozenset[int] = frozenset(),
    ) -> Any:
        if isinstance(value, _TaggedValue):
            tagged_value = str(value)
            if tagged_value == "!include" or tagged_value.startswith("!include_"):
                raise ValueError(
                    f"Unsupported Home Assistant include tag: {tagged_value}"
                )
            if tagged_value.startswith("!include "):
                include_name = tagged_value[len("!include ") :].strip().strip("'\"")
                if not include_name:
                    raise ValueError("Home Assistant !include tag has an empty path")

                base_dir = self.config_dir.resolve()
                include_path = (self.config_dir / include_name).resolve()
                if not include_path.is_relative_to(base_dir):
                    raise ValueError(
                        "Home Assistant !include path must stay inside the config directory"
                    )
                if include_path in include_stack:
                    raise ValueError(
                        f"Circular Home Assistant !include detected: {include_path}"
                    )
                if not include_path.is_file():
                    raise ValueError(
                        f"Home Assistant !include file not found: {include_path}"
                    )

                try:
                    included_text = include_path.read_text(encoding="utf-8")
                    included_value = yaml.load(included_text, Loader=SAFE_TAG_LOADER)  # noqa: S506
                except yaml.YAMLError as exc:
                    raise ValueError(
                        f"Invalid YAML syntax in include file {include_path}: {exc}"
                    ) from exc
                except OSError as exc:
                    raise ValueError(
                        f"Unable to read Home Assistant include file {include_path}: {exc}"
                    ) from exc

                return self._resolve_includes(
                    included_value,
                    include_stack | {include_path},
                    object_stack,
                )

            return value

        if isinstance(value, (dict, list)):
            object_id = id(value)
            if object_id in object_stack:
                raise ValueError(
                    "Recursive YAML aliases are not supported in recorder configuration"
                )
            nested_stack = object_stack | {object_id}
            if isinstance(value, dict):
                return {
                    key: self._resolve_includes(item, include_stack, nested_stack)
                    for key, item in value.items()
                }
            return [
                self._resolve_includes(item, include_stack, nested_stack)
                for item in value
            ]
        return value

    def _parse_foreign_block(self, raw_yaml: str) -> dict[str, Any]:
        try:
            loaded = yaml.load(raw_yaml, Loader=SAFE_TAG_LOADER)  # noqa: S506
        except yaml.YAMLError as exc:
            raise ValueError(
                f"Invalid YAML syntax in configuration.yaml recorder block: {exc}"
            ) from exc

        if not isinstance(loaded, dict):
            raise TypeError("Recorder configuration block must contain a YAML mapping")

        recorder_config = self._resolve_includes(loaded.get("recorder"))
        if recorder_config is None:
            return {}
        if not isinstance(recorder_config, dict):
            raise TypeError(
                "Recorder configuration must contain a YAML mapping or !include"
            )
        return recorder_config

    def _merge_configs(
        self, base: dict[str, Any], incoming: dict[str, Any]
    ) -> dict[str, Any]:
        merged = self.normalize_config(base)
        inc = self.normalize_config(incoming)

        for key in SCALAR_KEYS:
            if key in incoming and incoming[key] not in (None, "") and key in inc:
                merged[key] = inc[key]

        for section in ("exclude", "include"):
            for sub in LIST_SUBKEYS:
                merged[section][sub] = sorted(
                    set(merged[section][sub]) | set(inc[section][sub])
                )

        return self.normalize_config(merged)

    def _create_initial_backup(self) -> None:
        if not self.main_config_path.exists():
            return
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_target = self.backup_dir / f"configuration.yaml.{ts}.initial.bak"
        shutil.copy2(self.main_config_path, backup_target)

    def initialize_or_migrate(
        self, migrate_foreign: bool = True, is_first_run: bool = False
    ) -> dict[str, Any]:
        if is_first_run:
            self._create_initial_backup()

        scan = self.scan_main_config()
        current_cfg = self.load_managed_config()
        migrated_count = 0

        if migrate_foreign and scan["foreign_blocks"]:
            for blk in scan["foreign_blocks"]:
                parsed = self._parse_foreign_block(blk["raw_yaml"])
                current_cfg = self._merge_configs(current_cfg, parsed)
                migrated_count += 1

        self.save_managed_config(current_cfg)

        lines = (
            self.main_config_path.read_text(encoding="utf-8").splitlines()
            if self.main_config_path.exists()
            else []
        )
        comment_indices: set[int] = set()
        if migrate_foreign:
            for blk in scan["foreign_blocks"]:
                comment_indices.update(range(blk["start_line"], blk["end_line"] + 1))

        new_lines = [
            f"{COMMENT_PREFIX}{line}" if idx in comment_indices else line
            for idx, line in enumerate(lines)
        ]

        if not scan["has_managed_include"]:
            if new_lines and new_lines[-1].strip():
                new_lines.append("")
            new_lines.append(INCLUDE_LINE)
            
        if is_first_run:
            self.set_install_mode("auto")

        _atomic_write_text(self.main_config_path, "\n".join(new_lines) + "\n")
        return {"migrated_blocks": migrated_count}

    def create_managed_only(self) -> dict[str, Any]:
        """Creates recorder_manager.yaml without modifying configuration.yaml."""
        current_cfg = self.load_managed_config()
        self.save_managed_config(current_cfg)
        self.set_install_mode("manual")
        return {"manual_mode": True, "include_line": INCLUDE_LINE}

    def revert_configuration(self) -> dict[str, Any]:
        mode = self.get_install_mode()
        uncommented_lines = 0
        touched_main = False

        if mode == "auto" and self.main_config_path.exists():
            lines = self.main_config_path.read_text(encoding="utf-8").splitlines()
            restored: list[str] = []
            for line in lines:
                if MANAGED_INCLUDE_RE.match(line):
                    continue
                if line.startswith(COMMENT_PREFIX):
                    restored.append(line[len(COMMENT_PREFIX) :])
                    uncommented_lines += 1
                else:
                    restored.append(line)
            while restored and not restored[-1].strip():
                restored.pop()
            content = ("\n".join(restored) + "\n") if restored else ""
            _atomic_write_text(self.main_config_path, content)
            touched_main = True

        self.managed_config_path.unlink(missing_ok=True)
        self.mode_path.unlink(missing_ok=True)
        return {
            "mode": mode,
            "configuration_modified": touched_main,
            "uncommented_lines": uncommented_lines,
        }

    def create_manual_backup(self) -> dict[str, Any]:
        if not self.main_config_path.exists():
            raise ValueError("configuration.yaml not found")
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_name = f"configuration.yaml.{ts}.manual.bak"
        backup_target = self.backup_dir / backup_name
        shutil.copy2(self.main_config_path, backup_target)
        stat = backup_target.stat()
        return {
            "filename": backup_name,
            "size_bytes": stat.st_size,
            "modified_ts": stat.st_mtime,
        }

    def list_backups(self) -> list[dict[str, Any]]:
        if not self.backup_dir.exists():
            return []
        backups: list[dict[str, Any]] = []
        for path in sorted(self.backup_dir.glob("*.bak"), reverse=True):
            try:
                stat = path.stat()
                backups.append(
                    {
                        "filename": path.name,
                        "size_bytes": stat.st_size,
                        "modified_ts": stat.st_mtime,
                    }
                )
            except OSError:
                continue
        return backups

    def restore_backup(self, filename: str) -> dict[str, Any]:
        safe_name = Path(filename).name
        if safe_name != filename or not safe_name.endswith(".bak"):
            raise ValueError("Invalid backup filename")
        backup_path = (self.backup_dir / safe_name).resolve()
        if (
            not backup_path.is_relative_to(self.backup_dir.resolve())
            or not backup_path.is_file()
        ):
            raise ValueError(f"Backup file not found: {safe_name}")

        # Készítsünk egy biztonsági mentést a jelenlegi állapotról is visszaállítás előtt
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        if self.main_config_path.exists():
            ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
            shutil.copy2(
                self.main_config_path,
                self.backup_dir / f"configuration.yaml.{ts}.pre_restore.bak",
            )

        content = backup_path.read_text(encoding="utf-8")
        _atomic_write_text(self.main_config_path, content)
        return {"restored": safe_name}

    def import_managed_yaml(self, raw_yaml: str) -> dict[str, Any]:
        try:
            loaded = yaml.load(raw_yaml, Loader=SAFE_TAG_LOADER)  # noqa: S506
        except yaml.YAMLError as exc:
            raise ValueError(f"Invalid YAML syntax in uploaded file: {exc}") from exc
        if loaded is None:
            loaded = {}
        if not isinstance(loaded, dict):
            raise TypeError("Uploaded YAML must contain a mapping")
        return self.save_managed_config(loaded)

    def set_install_mode(self, mode: str) -> None:
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        _atomic_write_text(self.mode_path, f"{mode}\n")


    def get_install_mode(self) -> str:
        if self.mode_path.exists():
            mode = self.mode_path.read_text(encoding="utf-8").strip().lower()
            if mode in ("auto", "manual"):
                return mode
        if self.main_config_path.exists():
            text = self.main_config_path.read_text(encoding="utf-8")
            if COMMENT_PREFIX in text:
                return "auto"
        return "manual"
