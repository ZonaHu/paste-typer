"""Build a deterministic Chrome Web Store ZIP using only reviewed files."""
import hashlib
import json
import re
import struct
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILES = """
manifest.json LICENSE background.js content.js settings.js frameRouter.js
popup.html popup.js floating-ui.html floating-ui.js
icon16.png icon32.png icon48.png icon96.png icon128.png
content/adapterManager.js content/codeEditorAdapter.js content/codeMirrorAdapter.js
content/googleDocsAdapter.js content/graphemes.js content/inputAdapter.js
content/monacoAdapter.js content/splitCodeInputAdapter.js content/standardInputAdapter.js
content/targetTracker.js content/typoRate.js content/xtermAdapter.js
rows/fields.js rows/panel.html rows/panel.js rows/table.js
""".split()


def build():
    data = {}
    for name in FILES:
        path = ROOT / name
        if path.resolve() != path or not path.is_file():
            raise ValueError(f"Missing file or symlink: {name}")
        data[name] = path.read_bytes()
    manifest = json.loads(data["manifest.json"])
    version = manifest["version"]
    if manifest["manifest_version"] != 3 or not re.fullmatch(r"\d+(\.\d+){1,3}", version):
        raise ValueError("Check manifest version")
    for size, icon in manifest["icons"].items():
        if struct.unpack(">II", data[icon][16:24]) != (int(size), int(size)):
            raise ValueError(f"Check dimensions of {icon}")
    if manifest.get("host_permissions") or manifest.get("content_scripts"):
        raise ValueError("Unexpected host grants or automatically injected scripts")
    survey = re.search(rb"^const SURVEY_URL = '([^']*)';$", data["background.js"], re.M)
    if not survey or not re.fullmatch(
        rb"https://docs\.google\.com/forms/d/e/[A-Za-z0-9_-]+/viewform", survey[1]
    ):
        raise ValueError("Expected a Google Forms responder link without parameters")

    destination = ROOT / "dist" / f"store-{version}"
    destination.mkdir(parents=True, exist_ok=True)
    archive = destination / f"paste-typer-v{version}.zip"
    with zipfile.ZipFile(archive, "w") as output:
        for name, content in data.items():
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            output.writestr(entry, content, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(archive) as check:
        if check.namelist() != FILES or any(check.read(k) != v for k, v in data.items()):
            raise ValueError("ZIP verification failed")
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix(".sha256").write_text(f"{digest}  {archive.name}\n", encoding="ascii")
    print(f"{archive} ({len(data)} files, {archive.stat().st_size} bytes)\nSHA-256 {digest}")


if __name__ == "__main__":
    build()
