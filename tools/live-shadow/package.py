"""Build the V2.36 Windows overlay from a clean V2.35 distribution."""
import argparse
from pathlib import Path
import shutil


def replace(path, before, after, expected=1):
    text = path.read_text(encoding="utf-8")
    if text.count(before) != expected:
        raise ValueError(f"Unexpected V2.35 source in {path.name}")
    path.write_text(text.replace(before, after), encoding="utf-8")


def package(base, destination):
    if not (base / "V2.35-LES-MEG.md").is_file():
        raise ValueError("Select the extracted V2.35 distribution root")
    shutil.copytree(base, destination, ignore=shutil.ignore_patterns("data", "__pycache__"))
    here = Path(__file__).resolve().parent
    for name in ("evidence.py", "V2.36-LES-MEG.md"):
        shutil.copy2(here / name, destination / name)
    shadow = destination / "shadow.py"
    replace(shadow, "from capture_v2 import fetch", "from capture_v2 import fetch\nfrom evidence import recording")
    replace(shadow, "InTransit GPS V2.35 – Route Memory", "InTransit GPS V2.36 – Route Memory", expected=3)
    call = "                    capture(session,root/'kallstatus.json',(cap_end-current).total_seconds(),stop,update,request=request)"
    replace(shadow, call, "                    with recording(session, enabled=request is fetch):\n    " + call)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("base", type=Path)
    cli.add_argument("destination", type=Path)
    args = cli.parse_args()
    package(args.base, args.destination)
