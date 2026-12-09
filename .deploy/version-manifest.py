#!/usr/bin/env python3
import json
import os
import re
import sys
import tempfile
import tomllib

SEMVER = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$")


def fail(message):
    raise SystemExit(f"Ошибка: {message}")


def load(path, root):
    try:
        with open(path, encoding="utf-8") as handle:
            if path.endswith(".toml"):
                return tomllib.loads(handle.read())
            return json.load(handle)
    except FileNotFoundError:
        fail(f"отсутствует манифест {os.path.relpath(path, root)}")
    except (OSError, json.JSONDecodeError) as exc:
        fail(f"некорректный JSON {os.path.relpath(path, root)}: {exc}")
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as exc:
        fail(f"некорректный манифест {os.path.relpath(path, root)}: {exc}")


def updated_toml(path, root, document, field, target):
    if field != "version":
        fail(f"{os.path.relpath(path, root)}: поддерживается только поле version")
    with open(path, encoding="utf-8", newline="") as handle:
        text = handle.read()
    pattern = r"""(?m)^([ \t]*version[ \t]*=[ \t]*)(["'])([^"'\r\n]*)(\2)([ \t]*(?:\#[^\r\n]*)?)(?=\r?$)"""
    matches = list(re.finditer(pattern, text))
    if len(matches) != 1:
        fail(f"{os.path.relpath(path, root)}: нельзя безопасно обновить version")
    match = matches[0]
    result = text[: match.start(3)] + target + text[match.end(3) :]
    expected = dict(document)
    expected[field] = target
    try:
        if tomllib.loads(result) != expected:
            fail(f"{os.path.relpath(path, root)}: изменение затрагивает другие поля")
    except tomllib.TOMLDecodeError as exc:
        fail(f"некорректный TOML после обновления: {exc}")
    return result


def write_text(path, text):
    fd, temporary = tempfile.mkstemp(
        prefix=".version-", dir=os.path.dirname(path), text=True
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
            handle.write(text)
        os.replace(temporary, path)
    except BaseException:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        raise


def detect_indent(path):
    """Preserve existing indent (tabs for biome, spaces for npm lock)."""
    try:
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("\t"):
                    return "\t"
                stripped = line.lstrip(" ")
                if stripped and stripped != line:
                    return line[: len(line) - len(stripped)]
    except OSError:
        pass
    return "\t"


def write_json(path, document):
    indent = detect_indent(path)
    fd, temporary = tempfile.mkstemp(prefix=".version-", dir=os.path.dirname(path), text=True)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(document, handle, ensure_ascii=False, indent=indent)
            handle.write("\n")
        os.replace(temporary, path)
    except BaseException:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        raise


def parts(field):
    """Parse dotted paths with indexes and quoted keys: packages[\"\"].version."""
    tokens = []
    for match in re.finditer(
        r'\[(?:\"([^\"]*)\"|\'([^\']*)\'|(\d+))\]|([^.\[\]]+)',
        field,
    ):
        double_quoted, single_quoted, index, name = match.groups()
        if index is not None:
            tokens.append(int(index))
        elif double_quoted is not None:
            tokens.append(double_quoted)
        elif single_quoted is not None:
            tokens.append(single_quoted)
        else:
            tokens.append(name)
    if not tokens:
        fail(f"пустой field path: {field}")
    return tokens


def get(document, field):
    value = document
    for part in parts(field):
        value = value[part]
    return value


def put(document, field, value):
    tokens = parts(field)
    parent = document
    for part in tokens[:-1]:
        parent = parent[part]
    parent[tokens[-1]] = value


def read_config(root, config_path):
    config = load(config_path, root)
    if not isinstance(config, dict) or not isinstance(config.get("files"), list):
        fail(".version-bump.json должен содержать массив files")
    version = config.get("version")
    if not isinstance(version, str) or not SEMVER.fullmatch(version):
        fail(".version-bump.json содержит некорректную semver version")
    return config, version


def manifest_updates(root, config):
    updates = []
    # One document per path so multi-field files (marketplace, lock) share edits.
    by_path = {}
    for item in config["files"]:
        if not isinstance(item, dict) or not isinstance(item.get("path"), str) or not isinstance(item.get("field"), str):
            fail("каждая запись files требует path и field")
        rel = item["path"]
        path = os.path.abspath(os.path.join(root, rel))
        if os.path.commonpath((os.path.abspath(root), path)) != os.path.abspath(root):
            fail(f"путь манифеста выходит за пределы репозитория: {rel}")
        if path not in by_path:
            by_path[path] = load(path, root)
        document = by_path[path]
        try:
            value = get(document, item["field"])
        except (KeyError, IndexError, TypeError):
            fail(f"{rel} не содержит поле {item['field']}")
        if not isinstance(value, str) or not SEMVER.fullmatch(value):
            fail(f"{rel} не содержит корректное поле {item['field']}")
        updates.append((path, document, item["field"], value))
    return updates


def validate(root, config_path, tag):
    config, version = read_config(root, config_path)
    for path, _, field, value in manifest_updates(root, config):
        if value != version:
            fail(f"версия {os.path.relpath(path, root)}.{field} ({value}) отличается от {version}")
    if tag:
        tag_version = tag[1:] if tag.startswith("v") else tag
        if not SEMVER.fullmatch(tag_version) or tag_version != version:
            fail(f"CI_COMMIT_TAG ({tag}) должен совпадать с версией {version}")
    print(f"Проверка версий пройдена: {version}")


def bump(root, config_path, target):
    if not SEMVER.fullmatch(target):
        fail(f"версия не соответствует semver: {target}")
    config, current = read_config(root, config_path)
    updates = manifest_updates(root, config)
    for path, _, field, value in updates:
        if value != current:
            fail(f"рассинхронизация {os.path.relpath(path, root)}.{field}: {value} != {current}")
    toml_updates = {
        path: updated_toml(path, root, document, field, target)
        for path, document, field, _ in updates if path.endswith(".toml")
    }
    put(config, "version", target)
    for path, document, field, _ in updates:
        put(document, field, target)
    write_json(config_path, config)
    written = set()
    for path, document, _, _ in updates:
        if path in written:
            continue
        if path in toml_updates:
            write_text(path, toml_updates[path])
        else:
            write_json(path, document)
        written.add(path)
    print(f"Версия обновлена: {current} -> {target}")


def main():
    if len(sys.argv) < 4 or sys.argv[1] not in {"bump", "validate"}:
        raise SystemExit("Использование: version-manifest.py bump|validate ROOT CONFIG [VALUE]")
    mode, root, config_path = sys.argv[1:4]
    value = sys.argv[4] if len(sys.argv) > 4 else ""
    if mode == "bump":
        bump(root, config_path, value)
    else:
        validate(root, config_path, value)


if __name__ == "__main__":
    main()
