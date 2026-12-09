#!/usr/bin/env python3
"""Bounded RE1 PSX sound-bank recovery; no runtime sound approvals.

Reads HED/VB and the native sound-bank pointers in RDT. Outputs deduplicated
16-bit mono WAV previews and exact source/slot/tone provenance. The WAV rate
uses the tone's minimum note for audition; runtime pitch, ADSR, reverb and
game-event meanings remain separate evidence. No original files are changed.
"""
from __future__ import annotations
import argparse
from array import array
import hashlib
import json
import math
from pathlib import Path, PurePosixPath
import re
import struct
import sys
import wave

MAX_CONTAINER = 16 * 1024 * 1024
MAX_INPUT_BYTES = 512 * 1024 * 1024
MAX_OUTPUT_BYTES = 256 * 1024 * 1024
MAX_ROWS = 20000
FILTERS = ((0, 0), (60, 0), (115, -52), (98, -55), (122, -60))
HASH = re.compile(r"[0-9a-f]{64}")

def require(test, message):
    if not test:
        raise ValueError(message)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def file_sha(path):
    h = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()

def u16(data, offset):
    require(0 <= offset <= len(data) - 2, "Truncated uint16")
    return struct.unpack_from("<H", data, offset)[0]

def u32(data, offset):
    require(0 <= offset <= len(data) - 4, "Truncated uint32")
    return struct.unpack_from("<I", data, offset)[0]

def safe_path(value):
    path = PurePosixPath(value)
    require(isinstance(value, str) and value and not path.is_absolute()
            and all(p not in ("", ".", "..") for p in path.parts)
            and "\\" not in value and "\0" not in value, "Unsafe source path")
    return path

class Disc:
    """Read-only ISO9660 with bounded Form1 reads; XA is intentionally excluded."""
    def __init__(self, path, expected_sha256):
        require(path.is_file() and not path.is_symlink(), "A regular disc image is required")
        require(HASH.fullmatch(expected_sha256), "An exact source SHA256 is required")
        self.path = path
        self.size = path.stat().st_size
        require(32768 < self.size <= 1024 ** 3, "Disc size outside bounded range")
        self.initial_sha = file_sha(path)
        require(self.initial_sha == expected_sha256, "Disc SHA256 mismatch")
        self.f = path.open("rb")
        self.entries, self.read_bytes = {}, 0
        self.layout = None
        try:
            for sector, offset in ((2048, 0), (2352, 24), (2352, 16)):
                if 16 * sector + offset + 2048 > self.size:
                    continue
                d = self.raw(16 * sector + offset, 2048)
                if d[:7] == b"\x01CD001\x01":
                    self.layout = (sector, offset)
                    root = self.record(d, 156)
                    self.walk(root, "", set(), 0)
                    break
            require(self.layout is not None, "No supported ISO9660 primary descriptor")
        except Exception:
            self.f.close()
            raise
        self.provenance = {"kind": "original-disc", "bytes": self.size,
                           "sha256": self.initial_sha, "sha256Verified": True,
                           "sectorBytes": self.layout[0], "dataOffset": self.layout[1]}

    def raw(self, offset, count):
        require(0 <= offset <= self.size and 0 <= count <= self.size - offset, "Disc read out of bounds")
        self.f.seek(offset)
        data = self.f.read(count)
        require(len(data) == count, "Short disc read")
        return data

    @staticmethod
    def record(data, offset):
        length = data[offset]
        require(length >= 34 and offset + length <= len(data), "Invalid ISO record")
        name_length = data[offset + 32]
        require(name_length + 33 <= length, "Invalid ISO name")
        require(u32(data, offset + 2) == struct.unpack_from(">I", data, offset + 6)[0]
                and u32(data, offset + 10) == struct.unpack_from(">I", data, offset + 14)[0],
                "ISO mirrored extent/size fields disagree")
        return {"length": length, "extent": u32(data, offset + 2),
                "size": u32(data, offset + 10), "directory": bool(data[offset + 25] & 2),
                "name": data[offset + 33:offset + 33 + name_length].decode("latin1")}

    def extent(self, record, limit=MAX_CONTAINER):
        size, lba = record["size"], record["extent"]
        require(0 <= size <= limit, "Container exceeds bounded size")
        sector, base = self.layout
        result = bytearray()
        for offset in range(0, size, 2048):
            result += self.raw((lba + offset // 2048) * sector + base, min(2048, size - offset))
        return bytes(result)

    def walk(self, record, prefix, visited, depth):
        require(depth <= 12 and record["extent"] not in visited, "ISO directory cycle/depth limit")
        visited.add(record["extent"])
        data, offset = self.extent(record, 2 * 1024 * 1024), 0
        while offset < len(data):
            if data[offset] == 0:
                offset = (offset // 2048 + 1) * 2048
                continue
            entry = self.record(data, offset)
            offset += entry["length"]
            if entry["name"] in ("\0", "\x01"):
                continue
            name = re.sub(r";[0-9]+$", "", entry["name"])
            require("/" not in name and "\\" not in name, "Invalid ISO path segment")
            path = str(safe_path(prefix + name)).upper()
            if entry["directory"]:
                self.walk(entry, path + "/", visited, depth + 1)
            else:
                require(path not in self.entries and len(self.entries) < 20000, "Duplicate/excessive ISO entries")
                self.entries[path] = entry

    def read(self, path):
        data = self.extent(self.entries[path])
        self.read_bytes += len(data)
        require(self.read_bytes <= MAX_INPUT_BYTES, "Total source reads exceed bounded budget")
        return data

    def verify(self):
        require(self.path.stat().st_size == self.size and file_sha(self.path) == self.initial_sha,
                "Original disc changed during recovery")

    def close(self):
        self.f.close()

class Containers:
    """An explicit, hash-verified staged container manifest; never a home scan."""
    def __init__(self, root, manifest):
        require(root.is_dir() and not root.is_symlink(), "Regular staged source root required")
        require(manifest.is_file() and not manifest.is_symlink() and manifest.stat().st_size < 4 * 1024 * 1024,
                "Bounded container manifest required")
        raw = manifest.read_bytes()
        doc = json.loads(raw)
        require(isinstance(doc, dict) and type(doc.get("schema")) is int and doc["schema"] in (1, 2)
                and isinstance(doc.get("files"), list)
                and HASH.fullmatch(doc.get("sourceDiscSha256", "")), "Invalid staged input manifest")
        self.root, self.entries, self.read_bytes, self.observed = root.resolve(), {}, 0, {}
        for row in doc["files"]:
            path = str(safe_path(row["path"]))
            require(path.upper() not in self.entries and HASH.fullmatch(row.get("sha256", ""))
                    and type(row.get("bytes")) is int and 0 < row["bytes"] <= MAX_CONTAINER,
                    "Invalid/duplicate staged source row")
            self.entries[path.upper()] = {**row, "path": path}
        require(0 < len(self.entries) <= 20000, "Invalid staged source count")
        require(sum(row["bytes"] for row in self.entries.values()) <= MAX_INPUT_BYTES,
                "Staged source inventory exceeds total input budget")
        self.banks = None
        self.staging_omitted, self.staging_unresolved = [], []
        if doc["schema"] == 2:
            require(doc.get("status") in ("staged-audio-only-awaiting-core01-decode",
                                          "staged-with-unresolved-containers-awaiting-core01-decode")
                    and doc.get("sourceDiscHashVerifiedBefore") is True
                    and doc.get("sourceDiscHashVerifiedAfter") is True
                    and doc.get("originalSourcesChanged") is False
                    and doc.get("fullDiscTransferred") is False
                    and doc.get("completeRdtTransferred") is False
                    and doc.get("audioDecoded") is False
                    and isinstance(doc.get("banks"), list) and 0 < len(doc["banks"]) <= 2000,
                    "Audio-only staging integrity/scope claims are missing")
            self.banks = {}
            for row in doc["banks"]:
                path = str(safe_path(row["key"])).upper()
                kind = row.get("kind")
                require(path not in self.banks and kind in ("hed-vb", "rdt-parts"),
                        "Invalid/duplicate staged native bank")
                roles = ("header", "body") if kind == "hed-vb" else ("slots", "header", "body")
                require(all(str(safe_path(row[role])).upper() in self.entries for role in roles),
                        "A staged bank refers to a missing source blob")
                originals = row.get("sources") if kind == "hed-vb" else [row.get("source")]
                require(isinstance(originals, list) and len(originals) == (2 if kind == "hed-vb" else 1),
                        "Missing original container provenance")
                for original in originals:
                    require(isinstance(original, dict) and HASH.fullmatch(original.get("sha256", ""))
                            and type(original.get("bytes")) is int and 0 < original["bytes"] <= MAX_CONTAINER,
                            "Invalid original container provenance")
                    safe_path(original["path"])
                require(originals[0]["path"].upper() == path, "Original container identity mismatch")
                if kind == "rdt-parts":
                    slices = row.get("slices")
                    require(isinstance(slices, list) and len(slices) == 3
                            and {s.get("role") for s in slices} == set(roles), "Invalid RDT audio slices")
                    for piece in slices:
                        blob = self.entries[str(safe_path(piece["path"])).upper()]
                        require(piece["path"] == row[piece["role"]]
                                and piece["bytes"] == blob["bytes"] and piece["sha256"] == blob["sha256"]
                                and type(piece.get("offset")) is int and 0 <= piece["offset"]
                                and piece["offset"] + piece["bytes"] <= originals[0]["bytes"],
                                "RDT audio slice bounds/hash mismatch")
                    by_role = {s["role"]: s for s in slices}
                    require(by_role["slots"]["bytes"] == 192
                            and by_role["slots"]["offset"] >= 0x94
                            and by_role["slots"]["offset"] + 192 <= by_role["header"]["offset"]
                            and by_role["header"]["offset"] + by_role["header"]["bytes"] <= by_role["body"]["offset"],
                            "RDT staged audio ranges overlap or violate native ordering")
                self.banks[path] = row
            self.staging_omitted, self.staging_unresolved = doc.get("omitted", []), doc.get("unresolved", [])
            require(isinstance(self.staging_omitted, list) and isinstance(self.staging_unresolved, list),
                    "Invalid source staging diagnostics")
            diagnostics = self.staging_omitted + self.staging_unresolved
            identities = set(self.banks)
            for row in diagnostics:
                require(isinstance(row, dict) and HASH.fullmatch(row.get("sha256", ""))
                        and type(row.get("bytes")) is int and 0 <= row["bytes"] <= MAX_CONTAINER
                        and isinstance(row.get("reason"), str) and row["reason"],
                        "Invalid source staging diagnostic identity")
                path = str(safe_path(row["path"])).upper()
                require(path not in identities, "Duplicate staging diagnostic identity")
                identities.add(path)
            require(len(identities) <= 2000, "Source staging diagnostic count exceeds native bank budget")
            partial = bool(self.staging_unresolved)
            require(doc["status"] == ("staged-with-unresolved-containers-awaiting-core01-decode" if partial
                                      else "staged-audio-only-awaiting-core01-decode"),
                    "Source staging status hides unresolved containers")
            if "sourceScanCompleted" in doc or partial:
                require(doc.get("sourceScanCompleted") is True
                        and doc.get("selectedNativeEntries") == len(identities),
                        "Source staging native inventory coverage mismatch")
        self.provenance = {"kind": "staged-containers", "manifestSha256": sha(raw),
                           "declaredSourceDiscSha256": doc["sourceDiscSha256"],
                           "sourceDiscIndependentlyRehashed": False, "containerHashesVerified": False,
                           "stagingSchema": doc["schema"]}
        if doc["schema"] == 2:
            self.provenance.update(stagingStatus=doc["status"],
                                   stagingOmittedContainers=len(self.staging_omitted),
                                   stagingUnresolvedContainers=len(self.staging_unresolved))

    def read(self, path):
        row = self.entries[path.upper()]
        source = self.root / row["path"]
        require(source.is_file() and not source.is_symlink() and source.resolve().is_relative_to(self.root),
                "Staged source is missing or escapes root")
        require(source.stat().st_size == row["bytes"], "Staged container size mismatch")
        data = source.read_bytes()
        require(sha(data) == row["sha256"], "Staged container SHA256 mismatch")
        self.observed[path] = row
        self.read_bytes += len(data)
        require(self.read_bytes <= MAX_INPUT_BYTES, "Total staged reads exceed budget")
        return data

    def verify(self):
        for row in self.entries.values():
            source = self.root / row["path"]
            require(source.is_file() and not source.is_symlink() and source.resolve().is_relative_to(self.root)
                    and source.stat().st_size == row["bytes"] and file_sha(source) == row["sha256"],
                    "Staged container changed during recovery")
        self.provenance["containerHashesVerified"] = True

    def close(self):
        pass

def decode_spu(data):
    require(data and len(data) % 16 == 0 and len(data) <= 524288, "Invalid bounded SPU sample size")
    samples, previous, older = array("h"), 0, 0
    loop_start, end_frame, repeats, reserved_shift_frames = None, None, False, 0
    for offset in range(0, len(data), 16):
        control, flags = data[offset], data[offset + 1]
        predictor, shift = control >> 4, control & 15
        require(predictor <= 4 and flags <= 7, "Invalid SPU predictor/flags; refusing heuristic recovery")
        if shift > 12:
            shift, reserved_shift_frames = 9, reserved_shift_frames + 1
        a, b = FILTERS[predictor]
        if flags & 4:
            loop_start = len(samples)
        for packed in data[offset + 2:offset + 16]:
            for nibble in (packed & 15, packed >> 4):
                signed = nibble if nibble < 8 else nibble - 16
                value = ((signed * 4096) >> shift) + ((previous * a + older * b + 32) >> 6)
                value = min(32767, max(-32768, value))
                samples.append(value)
                older, previous = previous, value
        if flags & 1:
            end_frame, repeats = offset // 16, bool(flags & 2)
            break
    require(end_frame is not None, "SPU sample has no explicit end frame")
    require(not repeats or loop_start is not None, "Repeating sample lacks an explicit loop start")
    if sys.byteorder != "little":
        samples.byteswap()
    return samples.tobytes(), {"sampleCount": len(samples), "endFrame": end_frame,
                              "loopStartSample": loop_start, "loopEndSample": len(samples) if repeats else None,
                              "repeats": repeats, "reservedShiftFrames": reserved_shift_frames,
                              "trailingBytesAfterEnd": len(data) - (end_frame + 1) * 16}

def parse_vab(header, body, records):
    require(len(header) >= 0x820 and header[:4] == b"pBAV", "Missing native VAB header")
    programs, tones, vag_count = u16(header, 18), u16(header, 20), u16(header, 22)
    require(0 < programs <= 128 and 0 < vag_count <= 255 and tones <= programs * 16, "VAB counts out of range")
    size_table = 0x820 + programs * 0x200
    require(size_table + 512 <= len(header), "Truncated VAB tables")
    require(len(records) % 4 == 0 and len(records) <= 4096, "Invalid Capcom slot table")
    sizes = [u16(header, size_table + i * 2) * 8 for i in range(256)]
    offsets, position = [0] * 256, 0
    for i in range(1, 256):
        offsets[i], position = position, position + sizes[i]
    require(position <= len(body), "VAB sample sizes exceed body")
    packed, actual_tones, attrs = 0, 0, {}
    for index in range(128):
        p = 0x20 + index * 16
        count = header[p]
        require(count <= 16, "VAB program has too many tones")
        if not count:
            continue
        require(packed < programs, "Active programs exceed VAB count")
        for tone in range(count):
            t = 0x820 + packed * 0x200 + tone * 0x20
            attrs[(index, tone)] = {
                "program": index, "tone": tone, "programVolume": header[p + 1], "programPan": header[p + 4],
                "programRecordHex": header[p:p + 16].hex(), "toneRecordHex": header[t:t + 32].hex(),
                "toneMode": header[t + 1], "pitchBendMin": header[t + 12], "pitchBendMax": header[t + 13],
                "toneVolume": header[t + 2], "tonePan": header[t + 3], "centerNote": header[t + 4],
                "fineTune": header[t + 5], "minNote": header[t + 6], "maxNote": header[t + 7],
                "adsr1": u16(header, t + 16), "adsr2": u16(header, t + 18), "vag": u16(header, t + 22)}
        packed, actual_tones = packed + 1, actual_tones + count
    require(packed == programs and actual_tones == tones, "VAB declared program/tone counts disagree")
    result = []
    for slot in range(len(records) // 4):
        record = records[slot * 4:slot * 4 + 4]
        attr = attrs.get((record[1], record[2]))
        if attr is None:
            continue
        vag = attr["vag"]
        require(0 < vag <= vag_count and sizes[vag] > 0 and sizes[vag] % 16 == 0,
                "Slot refers to invalid native VAG data")
        rate = 44100 * 2 ** ((attr["minNote"] - attr["centerNote"] + attr["fineTune"] / 128) / 12)
        require(math.isfinite(rate) and 1000 <= rate <= 192000, "Tone preview rate is outside bounded range")
        result.append({"slot": slot, "slotRecordHex": record.hex(), "attributes": attr,
                       "unclassifiedSlotByte0": record[0], "unclassifiedSlotByte3": record[3],
                       "previewRateExact": rate, "previewRateHz": int(math.floor(rate + 0.5)),
                       "previewNote": attr["minNote"],
                       "previewRateEvidence": "native tone fields; minimum note selected for audition only",
                       "nativeEventKeyOnNoteVerified": False, "nativeSpuPitchRegisterVerified": False,
                       "adpcmOffset": offsets[vag], "adpcm": body[offsets[vag]:offsets[vag] + sizes[vag]]})
    return {"version": u32(header, 4), "bankId": u32(header, 8), "programs": programs,
            "tones": tones, "vagCount": vag_count, "masterVolume": header[24], "masterPan": header[25],
            "headerBytes": size_table + 512, "bodyBytesUsed": position, "slots": result}

def parse_hed(header, body):
    require(len(header) >= 16, "Truncated Capcom HED")
    offset = u32(header, len(header) - 8)
    require(0 < offset < len(header) - 8 and offset % 4 == 0, "Invalid Capcom HED VAB pointer")
    bank = parse_vab(header[offset:-8], body, header[:offset])
    bank["vabHeaderOffset"] = offset
    return bank

def parse_rdt(data):
    require(len(data) >= 0x94, "Truncated native RDT")
    slots, header, body = (u32(data, p) for p in (0x88, 0x8C, 0x90))
    if slots == header == body == 0:
        return None
    require(0 < slots and slots + 48 * 4 <= header < body <= len(data), "Invalid native RDT sound pointers")
    bank = parse_vab(data[header:body], data[body:], data[slots:slots + 48 * 4])
    bank.update(slotTableOffset=slots, vabHeaderOffset=header, vabBodyOffset=body)
    return bank

def write_wave(path, pcm, rate):
    with wave.open(str(path), "wb") as target:
        target.setnchannels(1)
        target.setsampwidth(2)
        target.setframerate(rate)
        target.writeframes(pcm)

def candidate_index(path):
    data = json.loads(path.read_text())
    require(data.get("status") == "candidate-cross-platform-names-not-gameplay-approved", "Candidate map status mismatch")
    index = {}
    for row in data["rows"]:
        key = (row["folder"].upper(), row["file"].upper(), row["slot"], row["expectedAdpcmBytes"])
        index.setdefault(key, []).append(row)
    return data, index

def native_reference_matches(reference, row):
    return (reference["expectedAdpcmBytes"] == row["adpcmBytes"]
            and ("expectedProgram" not in reference or reference["expectedProgram"] == row["attributes"]["program"])
            and ("expectedTone" not in reference or reference["expectedTone"] == row["attributes"]["tone"]))

def audition_shortlist(report, mapping):
    """Match actual native records, then cap duplicate audition alternatives.

    Labels remain PC candidates. These buckets organize listening work; they
    do not assign runtime events, character identities, floor types or timing.
    """
    native = {}
    for row in report["slots"]:
        folder, filename = PurePosixPath(row["containerPath"]).parts[-2:]
        filename = filename[:-4] if filename.endswith(".HED") else filename
        native.setdefault((folder, filename, row["slot"]), []).append(row)
    comparison, supported, by_name = [], set(), {}
    for ref in mapping["rows"]:
        found = native.get((ref["folder"].upper(), ref["file"].upper(), ref["slot"]), [])
        matches = [row for row in found if native_reference_matches(ref, row)]
        state = "native-record-fields-match" if matches else "native-record-fields-differ" if found else "native-slot-not-recovered"
        proof = {**ref, "comparison": state, "semanticMeaningVerified": False,
                 "matchingSampleIds": sorted({row["sampleId"] for row in matches})}
        if found and not matches:
            proof["observed"] = [{"container": row["containerPath"], "adpcmBytes": row["adpcmBytes"],
                                  "program": row["attributes"]["program"], "tone": row["attributes"]["tone"]} for row in found]
        comparison.append(proof)
        if matches:
            supported.add(ref["candidateName"])
            by_name.setdefault(ref["candidateName"], []).extend(matches)
    groups = [
        ("firearms-and-handling", "Shots and weapon handling; reload role and timing require listening/event evidence",
         ["GUN01", "SHOT01", "MAGNUM01", "GUN02", "SHOT02", "MAGNUM02", "GUN04", "SHOT03", "SHOT04", "MAGNUM"]),
        ("knife", "Knife candidates; swing versus contact role requires listening/event evidence",
         ["KNIFE01", "KNIFE02", "KNIFE03"]),
        ("footfalls", "Footstep candidates; surface assignments require listening and native event evidence",
         ["FT_CPA", "FT_WDA", "FT_CONCA", "FT_FLOA", "FT_CPB", "FT_WDB", "FT_CONCB", "FT_FLOB"]),
        ("character-hit-death", "Character vocal/effect candidates; actor and hit/death roles remain pending",
         ["CHRIS01", "JILL01", "REB01", "CHRIS04", "JILL04", "REB04", "CHRIS02", "CHRIS03", "JILL02", "JILL03", "REB02", "REB03"]),
        ("cerberus", "Cerberus candidate events; native mapping and listening still required",
         ["CER_CRYA", "CER_BITE", "CER_TAOA", "CER_FOOT", "CER_CRYB", "CER_KAMU", "CER_TAOB", "CER_RUNMX"]),
        ("zombie", "Zombie candidate events; attack, hurt and death assignment remain pending",
         ["Z_UNARUA", "Z_KAMU", "Z_TAORE", "Z_HEAD", "Z_UNARUB", "Z_OSOU", "Z_HKICK"]),
        ("ui-and-inventory", "Menu and item candidate events; meanings remain pending",
         ["CURSOR", "DECIDE", "CANCEL", "ITEM01", "ITEM02", "SPRAY"])]
    samples = {row["id"]: row for row in report["samples"]}
    output = []
    for identity, purpose, names in groups:
        candidates, added = [], set()
        maximum = 6 if identity == "firearms-and-handling" else 3 if identity == "knife" else 4
        all_ids = {row["sampleId"] for name in names for row in by_name.get(name, [])}
        for name in names:
            variants = 0
            for row in by_name.get(name, []):
                sample_id = row["sampleId"]
                if sample_id in added or variants >= 1 or len(added) >= maximum:
                    continue
                added.add(sample_id); variants += 1
                candidates.append({"candidateNames": sorted({label for label in names
                    if any(r["sampleId"] == sample_id for r in by_name.get(label, []))}),
                    **samples[sample_id], "nativeExample": {key: row[key] for key in
                        ("containerPath", "slot", "slotRecordHex", "attributes", "previewRateHz", "previewNote",
                         "previewRateEvidence", "adpcmSha256")},
                    "playbackPitchVerified": False, "envelopeVerified": False,
                    "listeningReviewed": False, "gameplayApproved": False})
        output.append({"id": identity, "purpose": purpose, "candidateNames": names, "samples": candidates,
                       "maximumFirstAuditionSamples": maximum,
                       "distinctNativeVariants": len(all_ids), "variantsOutsideFirstAudition": len(all_ids - added),
                       "namesWithoutNativeMatch": [name for name in names if name not in by_name]})
    all_names = {row["candidateName"] for row in mapping["rows"]}
    return {"schema": 1, "status": "pending-native-event-and-listening-review", "runtimeApprovalsChanged": False,
            "pitchPolicy": report["pitchPolicy"], "envelopePolicy": report["envelopePolicy"],
            "candidateNameCount": len(all_names), "candidateSourceRows": len(comparison),
            "namesWithMatchingNativeRecords": len(supported),
            "sourceRowsWithMatchingNativeRecords": sum(row["comparison"] == "native-record-fields-match" for row in comparison),
            "candidateNamesWithoutNativeMatch": sorted(all_names - supported),
            "maximumFirstAuditionSamples": 29, "maximumVariantsPerName": 1,
            "groups": output, "nativeReferenceComparison": comparison}

def recover(source, output, mapping):
    require(not output.exists(), "Output must be a new directory")
    output.mkdir(parents=True)
    (output / "samples").mkdir()
    map_doc, names = candidate_index(mapping)
    report = {"schema": 1, "format": "RE1 native SFX audition catalog v1", "status": "incomplete",
              "source": source.provenance, "runtimeApprovalsChanged": False, "originalSourcesChanged": None, "sourceUnchangedVerified": False,
              "excludedFormats": ["HSB sequenced music", "XAS/XA voice streams", "STR audiovisual streams"],
              "semanticApproval": "pending-native-record-and-listening-review", "wavPolicy": "16-bit mono, no normalization, no ADSR/reverb/gain synthesis",
              "pitchPolicy": "Audition uses native tone minimum note; event-specific playback pitch is unverified",
              "envelopePolicy": "Native program/tone records and ADSR registers are preserved, not rendered into previews",
              "candidateMap": {k: v for k, v in map_doc.items() if k != "rows"},
              "containers": [], "samples": [], "slots": [],
              "omitted": [{"phase": "source-staging", **row} for row in getattr(source, "staging_omitted", [])],
              "errors": [{"phase": "source-staging", **row} for row in getattr(source, "staging_unresolved", [])]}
    decoded, produced, sample_by_id = {}, 0, {}
    try:
        staged_banks = getattr(source, "banks", None)
        for path in sorted(staged_banks if staged_banks is not None else source.entries):
            parts = PurePosixPath(path).parts
            if len(parts) < 2:
                continue
            folder, filename = parts[-2:]
            is_hed = folder == "SOUND" and filename.endswith(".HED")
            is_rdt = re.fullmatch(r"STAGE[1-7]", folder) and filename.endswith(".RDT")
            if not (is_hed or is_rdt):
                continue
            if staged_banks is not None:
                staged = staged_banks[path]
                require(staged["kind"] == ("hed-vb" if is_hed else "rdt-parts"),
                        "Staged native bank kind disagrees with original path")
                # Read/hash staged blobs outside the per-bank decoder error handler:
                # source corruption is fatal, never an acceptable partial recovery.
                data, body = source.read(staged["header"]), source.read(staged["body"])
                slots = None if is_hed else source.read(staged["slots"])
                original = staged["sources"][0] if is_hed else staged["source"]
                container = {"path": path, "bytes": original["bytes"], "sha256": original["sha256"],
                             "sourceHashVerification": "verified-on-source-host; original container not transferred",
                             "stagedSourceKind": staged["kind"], "stagedHeaderSha256": sha(data),
                             "stagedBodySha256": sha(body)}
            else:
                data = source.read(path)
                container = {"path": path, "bytes": len(data), "sha256": sha(data)}
            try:
                if is_hed:
                    body_path = path[:-4] + ".VB"
                    if staged_banks is None:
                        require(body_path in source.entries, "HED body file is missing")
                        body = source.read(body_path)
                    else:
                        require(staged["sources"][1]["path"].upper() == body_path
                                and staged["sources"][0]["bytes"] == len(data)
                                and staged["sources"][0]["sha256"] == sha(data)
                                and staged["sources"][1]["bytes"] == len(body)
                                and staged["sources"][1]["sha256"] == sha(body),
                                "Whole HED/VB staging provenance differs from source bytes")
                    container.update(bodyPath=body_path, bodyBytes=len(body), bodySha256=sha(body))
                    bank = parse_hed(data, body)
                elif staged_banks is not None:
                    bank = parse_vab(data, body, slots)
                    offsets = {s["role"]: s["offset"] for s in staged["slices"]}
                    bank.update(slotTableOffset=offsets["slots"], vabHeaderOffset=offsets["header"],
                                vabBodyOffset=offsets["body"])
                    container["slices"] = staged["slices"]
                    require(bank["headerBytes"] == len(data) and bank["bodyBytesUsed"] == len(body),
                            "Staged RDT audio ranges contain unexpected bytes")
                else:
                    bank = parse_rdt(data)
                if bank is None:
                    report["omitted"].append({"path": path, "reason": "native sound pointers are all zero"})
                    continue
                container["bank"] = {k: v for k, v in bank.items() if k != "slots"}
                report["containers"].append(container)
                for row in bank["slots"]:
                    adpcm = row.pop("adpcm")
                    raw_hash = sha(adpcm)
                    if raw_hash not in decoded:
                        decoded[raw_hash] = decode_spu(adpcm)
                    pcm, proof = decoded[raw_hash]
                    sample_id = sha(struct.pack("<I", row["previewRateHz"]) + pcm)
                    if sample_id not in sample_by_id:
                        relative = "samples/" + sample_id + ".wav"
                        produced += len(pcm) + 44
                        require(produced <= MAX_OUTPUT_BYTES, "WAV output budget exceeded")
                        write_wave(output / relative, pcm, row["previewRateHz"])
                        sample = {"id": sample_id, "file": relative, "pcmSha256": sha(pcm),
                                  "wavSha256": file_sha(output / relative), "rateHz": row["previewRateHz"],
                                  "frames": len(pcm) // 2, "seconds": (len(pcm) // 2) / row["previewRateHz"]}
                        sample_by_id[sample_id] = sample
                        report["samples"].append(sample)
                    candidate_key = (folder, filename[:-4] if is_hed else filename, row["slot"], len(adpcm))
                    observed = {**row, "adpcmBytes": len(adpcm)}
                    matching_names = [ref["candidateName"] for ref in names.get(candidate_key, [])
                                      if native_reference_matches(ref, observed)]
                    report["slots"].append({"containerPath": path, **observed,
                                            "adpcmSha256": raw_hash, "sampleId": sample_id, "decode": proof,
                                            "candidateNames": sorted(set(matching_names)),
                                            "listeningReviewed": False, "gameplayApproved": False})
                    require(len(report["slots"]) <= MAX_ROWS, "Native slot count exceeds output budget")
            except ValueError as error:
                report["errors"].append({"path": path, "error": str(error)})
        source.verify()
        report["originalSourcesChanged"], report["sourceUnchangedVerified"] = False, True
        require(report["slots"], "No valid RE1 audio slots were recovered")
        report["status"] = "recovered-with-unresolved-containers" if report["errors"] else "recovered-for-audition"
    except Exception as error:
        report["status"], report["error"] = "failed-no-runtime-approval", str(error)
        raise
    finally:
        report.update(containerCount=len(report["containers"]), slotCount=len(report["slots"]),
                      uniqueWavCount=len(report["samples"]), outputWavBytes=produced)
        (output / "sfx-catalog.json").write_text(json.dumps(report, indent=2) + "\n")
        (output / "slice-audition.json").write_text(json.dumps(audition_shortlist(report, map_doc), indent=2) + "\n")
    return report

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--disc", type=Path)
    inputs.add_argument("--containers", type=Path)
    parser.add_argument("--expected-sha256")
    parser.add_argument("--input-manifest", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--candidate-map", type=Path, default=Path(__file__).with_name("candidate-slot-names.json"))
    args = parser.parse_args()
    if args.containers and args.input_manifest is None:
        parser.error("--containers requires --input-manifest")
    source = Disc(args.disc, args.expected_sha256 or "") if args.disc else Containers(args.containers, args.input_manifest)
    try:
        report = recover(source, args.out, args.candidate_map)
        print(json.dumps({k: report[k] for k in ("status", "containerCount", "slotCount", "uniqueWavCount", "outputWavBytes")}, sort_keys=True))
        if report["errors"]:
            return 2
    finally:
        source.close()
    return 0

if __name__ == "__main__":
    sys.exit(main())
