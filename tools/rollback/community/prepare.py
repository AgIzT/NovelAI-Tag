"""Export the exact pre-hub release with the community storage compatibility patch."""

import argparse
import hashlib
import io
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile


BASE = "f2169103a97a73ddf4b071ee83225bde629475d8"
HUB_BEFORE_FIXES = "14cf1a229adcb3992d256de52fb3d320de4b12ca"
HERE = Path(__file__).resolve().parent
PATCH = HERE / "community-storage.patch"
REPO = HERE.parents[2]


def run(command, **kwargs):
    result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **kwargs)
    sys.stdout.buffer.write(result.stdout)
    sys.stdout.buffer.flush()
    result.check_returncode()


def export_release(destination, revision):
    archive = subprocess.check_output(["git", "-c", "core.autocrlf=false", "archive", "--format=zip", revision], cwd=REPO)
    with ZipFile(io.BytesIO(archive)) as source:
        source.extractall(destination)


def build(destination):
    export_release(destination, BASE)
    # An exported tree can sit below the real checkout. Apply to this directory
    # without consulting the parent repository's index, config or worktree path.
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env["GIT_CEILING_DIRECTORIES"] = str(destination.parent)
    apply = ["git", "-c", "core.autocrlf=false", "apply", "--no-index"]
    patch = PATCH.read_text(encoding="utf-8")
    for options in (["--check", "--whitespace=error-all"], [], ["--reverse", "--check"]):
        run([*apply, *options, "-"], cwd=destination, env=env, input=patch.encode("utf-8"))

    # Compare the result with every full Git blob ID in the patch. This also
    # catches an apply accidentally restricted to an enclosing repository prefix.
    changed = 0
    for line in patch.splitlines():
        if line.startswith("diff --git "):
            path = destination / line.split(" b/", 1)[1]
        elif line.startswith("index "):
            expected = line.split()[1].split("..")[1]
            data = path.read_bytes()
            actual = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
            if actual != expected:
                raise ValueError(f"Patched file hash mismatch: {path}")
            changed += 1
    return changed


def prepare(destination, verify):
    if destination.exists():
        raise FileExistsError(f"Destination must be new: {destination}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".prepare-community-", dir=destination.parent) as temporary:
        tree = Path(temporary) / "release"
        tree.mkdir()
        changed = build(tree)
        if verify:
            original = Path(temporary) / "original"
            historical = Path(temporary) / "previous-hub"
            export_release(original, BASE)
            export_release(historical, HUB_BEFORE_FIXES)
            run(["node", str(HERE / "verify.mjs"), str(tree), str(original), str(historical)], cwd=REPO)
        tree.rename(destination)
    print(f"Prepared {destination}\nBase {BASE}\n{changed} patched blobs verified")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="a new directory for the complete release tree")
    parser.add_argument("--verify", action="store_true", help="exercise the original, bridge and new handlers over loopback HTTP")
    args = parser.parse_args()
    prepare(args.destination.resolve(), args.verify)
