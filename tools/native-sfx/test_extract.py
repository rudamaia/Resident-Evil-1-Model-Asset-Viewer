#!/usr/bin/env python3
"""Behavioral tests use synthetic records only; no game source is distributed."""
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest
import wave

SPEC = importlib.util.spec_from_file_location("native_sfx", Path(__file__).with_name("extract.py"))
sfx = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sfx)

def block(predictor=0, shift=12, flags=1, payload=None):
    return bytes((predictor * 16 + shift, flags)) + (payload if payload is not None else bytes(range(14)))

def bank(program=0, vag=1, records=None, pcm_block=None):
    # One active program can be anywhere among the128 program slots. Its
    # tone table is packed into block0, not indexed by the sparse program ID.
    header = bytearray(0x820 + 0x200 + 512)
    header[:4] = b"pBAV"
    struct.pack_into("<III", header, 4, 7, 42, len(header) + 16)
    struct.pack_into("<HHH", header, 18, 1, 1, 1)
    header[24:26] = bytes((127, 64))
    p = 0x20 + program * 16
    header[p:p + 5] = bytes((1, 100, 0, 0, 64))
    tone = 0x820
    header[tone + 2:tone + 8] = bytes((127, 64, 60, 0, 48, 72))
    struct.pack_into("<H", header, tone + 22, vag)
    struct.pack_into("<H", header, 0xA20 + 2, 2)
    record = records if records is not None else bytes((0, program, 0, 0))
    body = pcm_block or block()
    return bytes(header), body, record

class SpuTests(unittest.TestCase):
    def test_signed_nibble_order_and_exact_pcm(self):
        data = block(payload=bytes((0x87, 0xF1)) + bytes(12))
        pcm, proof = sfx.decode_spu(data)
        values = struct.unpack("<28h", pcm)
        self.assertEqual(values[:4], (7, -8, 1, -1))
        self.assertEqual(values[4:], (0,) * 24)
        self.assertEqual(proof["sampleCount"], 28)
        self.assertEqual(proof["trailingBytesAfterEnd"], 0)

    def test_predictor_history_survives_block_boundary(self):
        first = block(0, 0, 0, bytes([0x11]) * 14)
        second = block(1, 12, 1, bytes(14))
        pcm, _ = sfx.decode_spu(first + second)
        values = struct.unpack("<56h", pcm)
        # Independent analytical vector: filter1 is round(previous*60/64).
        self.assertEqual(values[27:33], (4096, 3840, 3600, 3375, 3164, 2966))

    def test_saturation_loop_and_stop_ignore_trailing_storage(self):
        first = block(1, 0, 4, bytes([0x77]) * 14)
        last = block(1, 0, 3, bytes([0x77]) * 14)
        pcm, proof = sfx.decode_spu(first + last + bytes(16))
        self.assertEqual(struct.unpack("<56h", pcm)[-1], 32767)
        self.assertEqual(proof["loopStartSample"], 0)
        self.assertEqual(proof["loopEndSample"], 56)
        self.assertTrue(proof["repeats"])
        self.assertEqual(proof["trailingBytesAfterEnd"], 16)

    def test_reject_truncated_invalid_predictor_and_missing_terminator(self):
        for data in (block()[:-1], block(5), block(flags=0), block(flags=0x80)):
            with self.subTest(data=data.hex()), self.assertRaises(ValueError):
                sfx.decode_spu(data)

    @unittest.skipUnless(shutil.which("ffmpeg"), "Independent FFmpeg decoder unavailable")
    def test_unfiltered_pcm_matches_independent_ffmpeg_vag_decoder(self):
        data = block(0, 5, 0, bytes([0xD2, 0x87, 0xF1, 0x60, 0x00, 0x99, 0xC3]) * 2) + block(0, 10, 1)
        expected, _ = sfx.decode_spu(data)
        header = bytearray(48)
        header[:4] = b"VAGp"
        struct.pack_into(">I", header, 4, 0x20)
        struct.pack_into(">II", header, 12, len(data), 22050)
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "synthetic.vag"
            source.write_bytes(header + data)
            out = subprocess.run(["ffmpeg", "-v", "error", "-i", str(source), "-f", "s16le", "-acodec", "pcm_s16le", "-"],
                                 check=True, capture_output=True).stdout
        self.assertEqual(out, expected)

class BankTests(unittest.TestCase):
    def test_sparse_program_and_all_zero_slot_is_real_sound(self):
        h, b, records = bank()
        parsed = sfx.parse_vab(h, b, records)
        self.assertEqual(len(parsed["slots"]), 1)
        self.assertEqual(parsed["slots"][0]["slotRecordHex"], "00000000")
        self.assertEqual(parsed["slots"][0]["previewRateHz"], 22050)
        h, b, records = bank(program=17)
        sparse = sfx.parse_vab(h, b, records)
        self.assertEqual(sparse["slots"][0]["attributes"]["program"], 17)

    def test_hed_and_rdt_recover_same_explicit_sample(self):
        h, b, records = bank()
        hed = records + h + struct.pack("<II", len(records), 0)
        from_hed = sfx.parse_hed(hed, b)
        rdt = bytearray(0x100)
        slots = len(rdt)
        rdt += records * 48
        vh = len(rdt)
        rdt += h
        vb = len(rdt)
        rdt += b
        struct.pack_into("<III", rdt, 0x88, slots, vh, vb)
        from_rdt = sfx.parse_rdt(bytes(rdt))
        self.assertEqual(from_hed["slots"][0]["adpcm"], from_rdt["slots"][0]["adpcm"])
        self.assertEqual(len(from_rdt["slots"]), 48)

    def test_reject_invalid_table_pointers_and_body_overrun(self):
        h, b, records = bank()
        with self.assertRaises(ValueError):
            sfx.parse_vab(h, b[:-1], records)
        with self.assertRaises(ValueError):
            sfx.parse_hed(records + h + struct.pack("<II", 0xFFFFFFFC, 0), b)
        bad = bytearray(0x100)
        struct.pack_into("<III", bad, 0x88, 0x80, 0x90, 0xA0)
        with self.assertRaises(ValueError):
            sfx.parse_rdt(bytes(bad))
        self.assertIsNone(sfx.parse_rdt(bytes(0x100)))

class RecoveryTests(unittest.TestCase):
    def test_audio_only_slice_manifest_preserves_native_provenance_and_deduplicates(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "blobs").mkdir()
            h, b, slots = bank()
            rdt_slots = slots * 48
            hed = slots + h + struct.pack("<II", 4, 0)
            source_rdt = bytearray(0x100) + rdt_slots + h + b + b"unrelated room data"
            struct.pack_into("<III", source_rdt, 0x88, 0x100, 0x1C0, 0x1C0 + len(h))
            files = []
            def put(data):
                digest = hashlib.sha256(data).hexdigest()
                path = "blobs/" + digest + ".bin"
                (root / path).write_bytes(data)
                files.append({"path": path, "bytes": len(data), "sha256": digest})
                return path
            hed_path, header_path, body_path, slot_path = put(hed), put(h), put(b), put(rdt_slots)
            rdt_source = {"path": "PSX/STAGE1/ROOM1000.RDT", "bytes": len(source_rdt),
                          "sha256": hashlib.sha256(source_rdt).hexdigest(), "extent": 1}
            slices = [{"role": role, "offset": offset, "bytes": len(data), "path": path,
                       "sha256": hashlib.sha256(data).hexdigest()}
                      for role, offset, data, path in (("slots", 0x100, rdt_slots, slot_path),
                          ("header", 0x1C0, h, header_path), ("body", 0x1C0 + len(h), b, body_path))]
            doc = {"schema": 2, "status": "staged-audio-only-awaiting-core01-decode",
                   "sourceDiscSha256": "a" * 64, "sourceDiscHashVerifiedBefore": True,
                   "sourceDiscHashVerifiedAfter": True, "originalSourcesChanged": False,
                   "fullDiscTransferred": False, "completeRdtTransferred": False, "audioDecoded": False,
                   "files": files, "banks": [
                       {"kind": "hed-vb", "key": "PSX/SOUND/WP001.HED", "header": hed_path, "body": body_path,
                        "sources": [{"path": "PSX/SOUND/WP001.HED", "bytes": len(hed), "sha256": hashlib.sha256(hed).hexdigest()},
                                    {"path": "PSX/SOUND/WP001.VB", "bytes": len(b), "sha256": hashlib.sha256(b).hexdigest()}]},
                       {"kind": "rdt-parts", "key": rdt_source["path"], "source": rdt_source,
                        "slots": slot_path, "header": header_path, "body": body_path, "slices": slices}]}
            manifest = root / "audio-inputs.json"
            manifest.write_text(json.dumps(doc))
            mapping = root / "names.json"
            mapping.write_text(json.dumps({"status": "candidate-cross-platform-names-not-gameplay-approved", "rows": []}))
            source = sfx.Containers(root, manifest)
            report = sfx.recover(source, root / "output", mapping)
            self.assertEqual(report["slotCount"], 49)
            self.assertEqual(report["uniqueWavCount"], 1)
            self.assertEqual(report["containers"][0]["sha256"], hashlib.sha256(hed).hexdigest())
            self.assertEqual(report["containers"][1]["slices"], slices)
            self.assertTrue(report["source"]["containerHashesVerified"])
            self.assertFalse(report["source"]["sourceDiscIndependentlyRehashed"])
            self.assertTrue(all(not row["gameplayApproved"] for row in report["slots"]))
            empty = {"path": "PSX/STAGE1/ROOM1010.RDT", "bytes": 0,
                     "sha256": hashlib.sha256(b"").hexdigest(), "reason": "empty-native-container"}
            damaged = {"path": "PSX/STAGE1/ROOM1020.RDT", "bytes": 12,
                       "sha256": hashlib.sha256(b"truncated123").hexdigest(),
                       "reason": "native-bank-format", "error": "Truncated RDT header"}
            doc.update(omitted=[empty], unresolved=[damaged], sourceScanCompleted=True, selectedNativeEntries=4)
            manifest.write_text(json.dumps(doc))
            with self.assertRaisesRegex(ValueError, "status hides unresolved"):
                sfx.Containers(root, manifest)
            doc["status"] = "staged-with-unresolved-containers-awaiting-core01-decode"
            manifest.write_text(json.dumps(doc))
            partial = sfx.recover(sfx.Containers(root, manifest), root / "partial", mapping)
            self.assertEqual(partial["status"], "recovered-with-unresolved-containers")
            self.assertEqual(partial["slotCount"], 49)
            self.assertEqual(partial["errors"], [{"phase": "source-staging", **damaged}])
            self.assertEqual(partial["omitted"], [{"phase": "source-staging", **empty}])
            self.assertEqual(partial["source"]["stagingUnresolvedContainers"], 1)
            doc["banks"][1]["slices"][0]["offset"] = len(source_rdt)
            manifest.write_text(json.dumps(doc))
            with self.assertRaisesRegex(ValueError, "bounds/hash"):
                sfx.Containers(root, manifest)

    def test_iso_2048_and_raw_mode1_mode2_read_exact_bank_bytes(self):
        def record(name, extent, size, directory=False):
            value = bytearray(33 + len(name) + ((33 + len(name)) % 2))
            value[0], value[25], value[32] = len(value), 2 if directory else 0, len(name)
            struct.pack_into("<I", value, 2, extent)
            struct.pack_into(">I", value, 6, extent)
            struct.pack_into("<I", value, 10, size)
            struct.pack_into(">I", value, 14, size)
            value[33:33 + len(name)] = name
            return bytes(value)
        h, b, slots = bank()
        hed = slots + h + struct.pack("<II", len(slots), 0)
        sectors = [bytearray(2048) for _ in range(27)]
        sectors[16][:7] = b"\x01CD001\x01"
        root_record = record(b"\0", 20, 2048, True)
        sectors[16][156:156 + len(root_record)] = root_record
        first = record(b"PSX", 21, 2048, True)
        second = record(b"SOUND", 22, 2048, True)
        files = record(b"WP001.HED;1", 23, len(hed)) + record(b"WP001.VB;1", 25, len(b))
        sectors[20][:len(first)] = first
        sectors[21][:len(second)] = second
        sectors[22][:len(files)] = files
        sectors[23][:2048] = hed[:2048]
        sectors[24][:len(hed) - 2048] = hed[2048:]
        sectors[25][:len(b)] = b
        with tempfile.TemporaryDirectory() as directory:
            for sector_size, offset in ((2048, 0), (2352, 16), (2352, 24)):
                with self.subTest(sector_size=sector_size, offset=offset):
                    raw = bytearray(sector_size * len(sectors))
                    for i, data in enumerate(sectors):
                        raw[i * sector_size + offset:i * sector_size + offset + 2048] = data
                    path = Path(directory) / "synthetic.bin"
                    path.write_bytes(raw)
                    source = sfx.Disc(path, hashlib.sha256(raw).hexdigest())
                    try:
                        self.assertEqual(source.layout, (sector_size, offset))
                        self.assertEqual(source.read("PSX/SOUND/WP001.HED"), hed)
                        self.assertEqual(source.read("PSX/SOUND/WP001.VB"), b)
                        source.verify()
                    finally:
                        source.close()

    def test_staged_hashes_duplicate_slots_and_no_runtime_approval(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "PSX/SOUND").mkdir(parents=True)
            h, b, records = bank(records=bytes(8))
            containers = {"PSX/SOUND/WP001.HED": records + h + struct.pack("<II", len(records), 0),
                          "PSX/SOUND/WP001.VB": b}
            rows = []
            for name, data in containers.items():
                (root / name).write_bytes(data)
                rows.append({"path": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
            manifest = root / "inputs.json"
            manifest.write_text(json.dumps({"schema": 1, "sourceDiscSha256": "a" * 64, "files": rows}))
            mapping = root / "names.json"
            mapping.write_text(json.dumps({"status": "candidate-cross-platform-names-not-gameplay-approved", "rows": [
                {"candidateName": "EXAMPLE", "folder": "SOUND", "file": "WP001", "slot": 0, "expectedAdpcmBytes": 16}]}))
            source = sfx.Containers(root, manifest)
            result = sfx.recover(source, root / "output", mapping)
            self.assertEqual(result["status"], "recovered-for-audition")
            self.assertEqual(result["slotCount"], 2)
            self.assertEqual(result["uniqueWavCount"], 1)
            self.assertFalse(result["runtimeApprovalsChanged"])
            self.assertTrue(result["sourceUnchangedVerified"])
            self.assertTrue(all(not row["gameplayApproved"] for row in result["slots"]))
            self.assertEqual(result["slots"][0]["candidateNames"], ["EXAMPLE"])
            with wave.open(str(root / "output" / result["samples"][0]["file"]), "rb") as audio:
                self.assertEqual((audio.getnchannels(), audio.getframerate(), audio.getnframes()), (1, 22050, 28))
            (root / "PSX/SOUND/WP001.VB").write_bytes(bytes(16))
            with self.assertRaises(ValueError):
                source.verify()

    def test_staged_symlink_and_outside_path_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = root / "inputs.json"
            manifest.write_text(json.dumps({"schema": 1, "sourceDiscSha256": "a" * 64,
                                           "files": [{"path": "../outside.VB", "bytes": 16, "sha256": "b" * 64}]}))
            with self.assertRaises(ValueError):
                sfx.Containers(root, manifest)

if __name__ == "__main__":
    unittest.main()
