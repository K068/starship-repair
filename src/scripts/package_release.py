"""Create a portable, symlink-free server + web ZIP from a clean pnpm build."""

import argparse
import json
import os
import shutil
import subprocess
import tempfile
from hashlib import sha256
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "package.json").read_text())["version"]
NAME = f"starship-repair-v{VERSION}"
PNPM = ["node", os.environ["npm_execpath"]] if os.environ.get("npm_execpath") else ["pnpm"]


def install_runtime(stage):
    # pnpm's hoisted linker includes every workspace importer even with --filter.
    # In the temporary copy only, omit the web importer. All package resolutions,
    # integrity checks and the original lockfile stay unchanged.
    for path in [
        "package.json",
        "pnpm-workspace.yaml",
        "apps/server/package.json",
        "packages/shared/package.json",
    ]:
        (stage / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / path, stage / path)
    lock = (ROOT / "pnpm-lock.yaml").read_text()
    web = lock.index("\n  apps/web:\n")
    shared = lock.index("\n  packages/shared:\n", web)
    (stage / "pnpm-lock.yaml").write_text(lock[:web] + lock[shared:])
    subprocess.run(
        [*PNPM, "install", "--prod", "--frozen-lockfile", "--ignore-scripts", "--node-linker=hoisted"],
        cwd=stage,
        check=True,
    )


def runtime_files(stage):
    for item in (ROOT / "scripts/release").iterdir():
        if item.is_file():
            yield item.name, item
    yield "LICENSE", ROOT.parent / "LICENSE"
    for item in (ROOT / "apps/web/dist").rglob("*"):
        if item.is_file():
            yield "src/" + item.relative_to(ROOT).as_posix(), item
    for package, target in [
        ("apps/server", "src/apps/server"),
        ("packages/shared", "src/node_modules/@starship/shared"),
    ]:
        source = ROOT / package
        yield target + "/package.json", source / "package.json"
        for item in (source / "dist").glob("*.js"):
            if not item.name.startswith("test"):
                yield target + "/dist/" + item.name, item
    # Exclude package authoring fixtures and package-manager metadata.
    skip = {
        "test",
        "tests",
        "__tests__",
        "example",
        "examples",
        "benchmark",
        "benchmarks",
        "bench",
        "docs",
        "integration",
        "fixtures",
        "@types",
        "coverage",
    }
    for folder in ["node_modules", "apps/server/node_modules"]:
        for item in (stage / folder).rglob("*"):
            rel = item.relative_to(stage)
            if any(part.startswith(".") or part in skip for part in rel.parts):
                continue
            if item.is_symlink():
                if rel.as_posix() != "apps/server/node_modules/@starship/shared":
                    raise ValueError(f"Unexpected runtime link: {rel}")
                continue
            if not item.is_file() or item.suffix in {".ts", ".map", ".sh", ".yml", ".yaml"}:
                continue
            if item.suffix in {".node", ".exe", ".dll", ".so", ".dylib"}:
                raise ValueError(f"Platform-specific dependency: {rel}")
            yield "src/" + rel.as_posix(), item


def pack(output):
    for required in [
        "apps/web/dist/index.html",
        "apps/web/dist/index.html.br",
        "apps/web/dist/THIRD-PARTY.txt",
        "apps/server/dist/index.js",
        "packages/shared/dist/index.js",
    ]:
        if not (ROOT / required).is_file():
            raise SystemExit(f"Missing {required}. Run pnpm build first.")
    output.mkdir(parents=True, exist_ok=True)
    archive = output / (NAME + ".zip")
    with tempfile.TemporaryDirectory(prefix="starship-") as tmp:
        stage = Path(tmp)
        install_runtime(stage)
        files = sorted(runtime_files(stage))
        if len({entry.lower() for entry, _ in files}) != len(files):
            raise ValueError("Case-insensitive paths must be unique")
        with ZipFile(archive, "w") as bundle:
            for entry, path in files:
                info = ZipInfo(NAME + "/" + entry)
                info.create_system = 3
                info.external_attr = (0o100755 if entry == "start.sh" else 0o100644) << 16
                data = path.read_bytes()
                if entry.endswith(".cmd"):
                    data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
                bundle.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    digest = sha256(archive.read_bytes()).hexdigest()
    (output / "SHA256SUMS.txt").write_bytes(f"{digest}  {archive.name}\n".encode())
    print(f"{archive} ({archive.stat().st_size:,} bytes, {len(files)} files)\nSHA-256  {digest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT.parent / "dist/release")
    pack(parser.parse_args().output.resolve())
