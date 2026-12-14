"""Verify the Android reader font catalog and its assets, optionally inside an APK."""
import json
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

mobile = Path(__file__).resolve().parents[1]
assets = mobile / "modules/readium/android/src/main/assets"
catalog = "reading-font-catalog.json"

if len(sys.argv) > 1:
    apk = ZipFile(sys.argv[1])
    read = lambda name: apk.read("assets/" + name)
else:
    def read(name):
        path = assets / name
        if not path.is_file() and name.startswith("fonts/"):
            path = mobile / "assets/fonts" / PurePosixPath(name).name
        return path.read_bytes()

families = json.loads(read(catalog))
assert len(families) == 16 and families[0]["name"] == "Literata"
assert len({family["name"] for family in families}) == len(families)
assert {"Charis", "Atkinson Hyperlegible Next", "OpenDyslexic"} <= {
    family["name"] for family in families
}
used = set()
for family in families:
    assert b"SIL OPEN FONT LICENSE" in read(family["license"]).upper()
    assert family["fallback"] in {"serif", "sans-serif"}
    for italic in (False, True) if family["name"] != "Lexend" else (False,):
        assert any(
            face["italic"] is italic
            and face["minWeight"] <= weight <= face["maxWeight"]
            for face in family["faces"] for weight in (400,)
        )
        assert any(
            face["italic"] is italic and face["minWeight"] <= 700 <= face["maxWeight"]
            for face in family["faces"]
        )
    for face in family["faces"]:
        path = face["asset"]
        assert path not in used and ".." not in PurePosixPath(path).parts
        assert 1 <= face["minWeight"] <= face["maxWeight"] <= 1000
        assert read(path)[:4] in {b"\x00\x01\x00\x00", b"OTTO"}
        used.add(path)
print(f"Verified {len(families)} Android reader font families, {len(used)} faces and all notices")
