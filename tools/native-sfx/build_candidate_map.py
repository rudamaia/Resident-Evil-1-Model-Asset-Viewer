#!/usr/bin/env python3
"""Rebuild pending name candidates from one exact primary metadata snapshot."""
import argparse
import hashlib
import json
from pathlib import Path
import re

SOURCE_COMMIT = "01730553e0a6430048f9043a5fe3a3de28654208"
SOURCE_SHA256 = "ac491e04187ed0265ef4befc05738252c577a82e620ffb95e2f5583d72e7b3ee"
SOURCE_BLOB = "909d886c5dcdc8fb72631112528c8988f1782ca0"
SOURCE_PATH = "tools/asset_migrator/src/core/Ps1AudioManifest.h"

def build(source):
    data = source.read_bytes()
    blob = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
    if hashlib.sha256(data).hexdigest() != SOURCE_SHA256 or blob != SOURCE_BLOB:
        raise ValueError("Primary source is not the exact reviewed immutable metadata blob")
    content = data.decode("utf-8").split("inline constexpr Ps1SfxEntry kPs1Sfx[] = {", 1)[1].split("\n};", 1)[0]
    rows = []
    for match in re.finditer(r'^\s*\{"([^"\n]+)", "([^"\n]+)", "([^"\n]+)", (\d+), (\d+)\},([^\n]*)$', content, re.M):
        name, folder, filename, slot, size, comment = match.groups()
        row = {"candidateName": name, "folder": folder, "file": filename,
               "slot": int(slot), "expectedAdpcmBytes": int(size)}
        evidence = re.search(r"prog (\d+) tone (\d+), (\d+) Hz", comment)
        if evidence:
            row.update(expectedProgram=int(evidence[1]), expectedTone=int(evidence[2]),
                       referencePreviewRateHz=int(evidence[3]))
        rows.append(row)
    if len(rows) != 1391 or len({row["candidateName"] for row in rows}) != 378:
        raise ValueError("Reviewed primary candidate table cardinality changed")
    return {"schema": 1, "status": "candidate-cross-platform-names-not-gameplay-approved",
            "sourceRepository": "https://github.com/ecruells/resident-evil-pc-decomp",
            "sourceCommit": SOURCE_COMMIT, "sourcePath": SOURCE_PATH,
            "sourceFileSha256": SOURCE_SHA256, "sourceGitBlob": SOURCE_BLOB,
            "sourceLicense": "GPL-3.0 (mapping metadata; decoder is independently implemented)",
            "scope": "PC-name correspondence from the primary reverse-engineering project. Exact USA PSX slot, size and decoded audio require independent confirmation; names are never runtime approvals.",
            "rows": rows}

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--out", type=Path, default=Path(__file__).with_name("candidate-slot-names.json"))
    args = parser.parse_args()
    args.out.write_text(json.dumps(build(args.source), indent=2) + "\n")
