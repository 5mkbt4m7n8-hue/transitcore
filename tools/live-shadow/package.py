"""Build a new, offline V2.37 Windows directory without copying user data."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import shutil
import tempfile

HERE = Path(__file__).resolve().parent


def package(destination):
    destination = destination.resolve()
    if destination.exists() or destination.is_relative_to(HERE / "runtime"):
        raise ValueError("Choose a new output directory outside runtime")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        root = Path(tmp) / "shadow"
        manifest = json.loads((HERE / "runtime/frozen-sha256.json").read_text())
        for name in manifest:
            source = HERE / "runtime" / name
            if not source.resolve().is_relative_to(HERE / "runtime"):
                raise ValueError(name)
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            data = source.read_bytes()
            # Shared main snapshots are stored with LF. Recover Windows bytes
            # only when the original frozen digest verifies the conversion.
            if sha256(data).hexdigest().upper() != manifest[name]:
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            if sha256(data).hexdigest().upper() != manifest[name]:
                raise ValueError(f"Frozen source checksum mismatch: {name}")
            target.write_bytes(data)
        for name in ("shadow.py", "verify.py", "compare.mjs", "frozen-sha256.json",
                     "Launch.ps1", "Installer-InTransit-LiveShadow.cmd",
                     "Start-InTransit-LiveShadow.cmd", "Stopp-InTransit-LiveShadow.cmd"):
            source = HERE / "runtime" / name
            data = source.read_bytes()
            if source.suffix in {".cmd", ".ps1"}:
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            (root / name).write_bytes(data)
        for name in ("evidence.py", "README.md"):
            shutil.copyfile(HERE / name, root / name)
        root.rename(destination)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("destination", type=Path)
    package(cli.parse_args().destination)
