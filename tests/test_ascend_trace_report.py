import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from xml.etree import ElementTree

SCRIPT = Path(__file__).resolve().parents[1] / "skills/research/pytorch-perf-tuning/assets/ascend_trace_report.py"
PLOT = SCRIPT.with_name("ascend_trace_plot.py")
BASE = 1_795_986_387_009_280_935
END = BASE + 200_000_000
TID = (42 << 32) + 42


class AscendTraceReportTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.trace = Path(directory.name) / "trace #0.db"
        with sqlite3.connect(self.trace) as db:
            db.executescript("""
                CREATE TABLE TASK(globalTaskId, startNs, endNs, streamId, taskType, connectionId, globalPid, deviceId);
                CREATE TABLE STRING_IDS(id, value);
                CREATE TABLE RANK_DEVICE_MAP(rankId, deviceId);
                CREATE TABLE STEP_TIME(id, startNs, endNs);
                CREATE TABLE SESSION_TIME_INFO(startTimeNs, endTimeNs);
                CREATE TABLE COMPUTE_TASK_INFO(globalTaskId, name, inputShapes, inputDataTypes, blockNum, mixBlockNum);
                CREATE TABLE COMMUNICATION_TASK_INFO(globalTaskId, size, srcRank, dstRank, linkType);
                CREATE TABLE ENUM_HCCL_LINK_TYPE(id, name);
                CREATE TABLE COMMUNICATION_OP(opId, startNs, endNs, deviceId, opName);
                CREATE TABLE CANN_API(startNs, endNs, globalTid, connectionId, name);
                CREATE TABLE PYTORCH_API(startNs, endNs, globalTid, connectionId, name, type);
                CREATE TABLE CONNECTION_IDS(id, connectionId);
                INSERT INTO RANK_DEVICE_MAP VALUES (0,4);
                INSERT INTO STRING_IDS VALUES (1,'KERNEL_AICORE'), (2,'KERNEL_AIVEC'), (3,'SDMA'),
                    (4,'EVENT_WAIT'), (5,'MEMCPY_ASYNC'), (6,'AI_CORE'),
                    (7,'ExampleMatMul'), (8,'4096,2048'), (9,'6144,2048'), (10,'DT_BF16'),
                    (11,'example.forward'), (12,'example.backward'), (13,'aclrtSynchronizeStream'),
                    (14,'launch'), (15,'Enqueue@MatMul'), (16,'Dequeue@MatMul'), (17,'hcom_allReduce');
                INSERT INTO COMPUTE_TASK_INFO VALUES (2,7,8,10,24,48), (2,7,8,10,24,48), (4,7,9,10,24,0);
                INSERT INTO ENUM_HCCL_LINK_TYPE VALUES (1,'ON_CHIP'), (2,'HCCS');
                INSERT INTO COMMUNICATION_TASK_INFO VALUES
                    (9,128,0,4294967295,1), (10,256,0,1,2), (10,256,0,1,2), (11,0,0,1,2);
                INSERT INTO CONNECTION_IDS VALUES (1,602), (2,602), (3,106);
            """)
            db.execute("INSERT INTO SESSION_TIME_INFO VALUES (?,?)", (BASE - 100_000, END + 1_000_000))
            db.executemany("INSERT INTO STEP_TIME VALUES (?,?,?)", [(3, BASE, BASE + 100_000_000),
                                                                    (4, BASE + 100_000_020, END)])
            events = [
                (1, -30_000, 20_000, 3, 2),
                (2, 30_000, 60_000, 3, 1),
                (3, 50_000, 90_000, 3, 2),
                (4, 150_000, 210_000, 3, 1),
                (5, 3_000_000, 3_040_000, 3, 2),
                (6, 199_900_000, 200_100_000, 3, 2),
                (7, 60_000, 180_000, 3, 4),
                (8, 80_000, 170_000, 3, 5),
                (9, 0, 192_000, 5, 3),
                (10, 199_800_000, 200_200_000, 5, 3),
                (11, 200_000, 500_000, 5, 3),
                (12, 20_000, 600_000, 5, 6),
                (13, 0, 10_000, 6, 1),
            ]
            db.executemany("INSERT INTO TASK VALUES (?,?,?,?,?,?,42,4)",
                           [(tid, BASE + a, BASE + b, stream, kind, tid + 100) for tid, a, b, stream, kind in events])
            db.executemany("INSERT INTO CANN_API VALUES (?,?,?,?,?)", [
                (BASE + 91_000, BASE + 109_000, TID, 203, 13),
                (BASE + 120_000, BASE + 125_000, TID + 1, 104, 14),
                (BASE + 199_865_000, BASE + 199_875_000, TID + 1, 106, 14),
            ])
            db.executemany("INSERT INTO PYTORCH_API VALUES (?,?,?,?,?,50001)", [
                (BASE, BASE + 210_000, TID, 0, 11),
                (BASE + 210_000, BASE + 3_100_000, TID, 0, 12),
                (BASE + 110_000, BASE + 116_000, TID, 1, 15),
                (BASE + 115_000, BASE + 142_000, TID + 1, 2, 16),
                (BASE + 199_860_000, BASE + 199_867_000, TID, 3, 15),
            ])
            db.execute("INSERT INTO COMMUNICATION_OP VALUES (20,?,?,4,17)", (BASE + 2_950_000, BASE + 3_020_000))
        db.close()

    def cli(self, *flags, check=True):
        return subprocess.run([sys.executable, "-B", str(SCRIPT), str(self.trace), *map(str, flags)],
                              text=True, capture_output=True, check=check)

    def test_stream_unions_and_targeted_dispatch(self):
        result = self.cli("--steps", 3, 4, "--exclude-stream", 6, "--match", "MatMul", "--phase", "forward=example.forward", "--json")
        report = json.loads(result.stdout)
        self.assertIsNone(report["common"])
        data, = report["ranks"]
        self.assertEqual(data["window_ns"], [BASE, END])
        self.assertEqual(set(data["streams"]), {"3", "5"})
        main = data["streams"]["3"]
        self.assertEqual((main["kernel_count"], main["short_kernel_count"], main["kernel_union_ns"]), (5, 4, 280_000))
        self.assertEqual(main["no_kernel_ns"], 199_720_000)
        self.assertEqual(main["both_short"], {"count": 3, "ns": 2_860_000})
        self.assertEqual(main["both_short_le_1ms"], {"count": 2, "ns": 70_000})
        self.assertEqual(main["gap_bins"][">100ms"], {"count": 1, "ns": 196_860_000})
        self.assertEqual(main["top_gaps"][0]["next_kernels"][0]["connection_id"], 106)
        self.assertEqual(main["activity_union_ns"], {"copy": 90_000, "event_wait": 120_000})
        self.assertEqual([(row["input_shapes"], row["mix_blocks"], row["kernel_count"]) for row in data["hotspots"]],
                         [("6144,2048", 0, 1), ("4096,2048", 48, 1)])
        comm = data["streams"]["5"]
        self.assertEqual(comm["kernel_count"], 0)
        self.assertEqual(comm["activity_union_ns"]["sdma_unverified"], 300_000)
        self.assertEqual(comm["sdma_by_route"]["ON_CHIP"],
                         {"records": 1, "full_task_bytes": 128, "edge_task_bytes": 0, "union_ns": 192_000, "unknown_bytes_records": 0})
        self.assertEqual(comm["sdma_by_route"]["HCCS inter-rank"],
                         {"records": 1, "full_task_bytes": 0, "edge_task_bytes": 256, "union_ns": 200_000, "unknown_bytes_records": 0})
        host = data["host"]
        self.assertEqual(host["recorded_calls"]["synchronize"]["union_ns"], 18_000)
        self.assertEqual(host["phases"]["forward"]["host_union_ns"], 210_000)
        self.assertIsNone(host["phases"]["forward"]["device_overlap_bounds_ns"])
        self.assertIsNone(host["main_stream_attribution"])
        self.assertEqual(host["phases"]["backward"]["status"], "no_observed_scope")

    def test_list_and_reject_wrong_window_or_ambiguous_identity(self):
        with sqlite3.connect(self.trace) as db:
            db.execute("INSERT INTO TASK VALUES (30,?,?,7,1,130,84,4)", (BASE + 10, BASE + 20))
        db.close()
        inventory = json.loads(self.cli("--list").stdout)
        self.assertEqual([item["pid"] for item in inventory["identities"]], [42, 84])
        matched = json.loads(self.cli("--list", "--match", "FORWARD").stdout)
        self.assertEqual(matched["scope_examples"], [["example.forward", 1]])
        for flags, message in [(("--steps", 3, 4), "Select one kernel-producing PID/device"),
                               (("--steps", 3, 5, "--pid", 42), "do not form a complete range"),
                               (("--window-ns", BASE - 200_000, END, "--pid", 42), "inside the recorded session")]:
            result = self.cli(*flags, check=False)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(message, result.stderr)
            self.assertFalse(result.stdout)
        text = self.cli("--steps", 3, 4, "--pid", 42, "--stream", 3, "--top", 1).stdout
        self.assertIn("stream 3 (largest kernel union): kernels 5 / short 4", text)
        self.assertNotIn("stream 5", text)

    def test_missing_payload_is_unknown(self):
        with sqlite3.connect(self.trace) as db:
            db.execute("DROP TABLE COMMUNICATION_TASK_INFO")
        db.close()
        data, = json.loads(self.cli("--window-ns", BASE, END, "--stream", 5, "--json").stdout)["ranks"]
        self.assertFalse(data["sdma_byte_metadata"])
        self.assertIsNone(data["streams"]["5"]["sdma_by_route"])

    def test_wal_needs_a_standalone_snapshot_without_touching_the_source(self):
        with closing(sqlite3.connect(self.trace)) as db:
            self.assertEqual(db.execute("PRAGMA journal_mode=WAL").fetchone(), ("wal",))
        wal = self.trace.with_name(self.trace.name + "-wal")
        shm = self.trace.with_name(self.trace.name + "-shm")
        self.assertFalse(wal.exists() or shm.exists())
        result = self.cli("--list", check=False)
        self.assertFalse(wal.exists() or shm.exists())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("WAL", result.stderr)

        snapshot = self.trace.with_name("snapshot.db")
        with closing(sqlite3.connect(self.trace)) as writer, closing(sqlite3.connect(snapshot)) as target:
            writer.execute("INSERT INTO TASK VALUES (30,?,?,7,1,130,84,4)", (BASE + 10, BASE + 20))
            writer.commit()
            frames = wal.read_bytes()
            self.assertGreater(len(frames), 32)
            blocked = self.cli("--list", check=False)
            self.assertNotEqual(blocked.returncode, 0)
            self.assertEqual(blocked.stdout, "")
            self.assertEqual(wal.read_bytes(), frames)
            writer.backup(target)
            self.assertEqual(target.execute("PRAGMA journal_mode=DELETE").fetchone(), ("delete",))
        inventory = json.loads(subprocess.check_output([sys.executable, "-B", str(SCRIPT), str(snapshot), "--list"]))
        self.assertEqual([row["pid"] for row in inventory["identities"]], [42, 84])

    def test_two_ranks_and_calibrated_host_evidence(self):
        peer = self.trace.with_name("peer.db")
        shutil.copyfile(self.trace, peer)
        with sqlite3.connect(peer) as db:
            db.execute("UPDATE RANK_DEVICE_MAP SET rankId=1,deviceId=5")
            db.execute("UPDATE TASK SET globalPid=43,deviceId=5")
            db.execute("UPDATE COMMUNICATION_OP SET deviceId=5")
            db.execute("UPDATE PYTORCH_API SET globalTid=globalTid+?", ((1 << 32) + 1,))
            db.execute("UPDATE CANN_API SET globalTid=globalTid+?", ((1 << 32) + 1,))
        db.close()
        cold = json.loads(self.cli(peer, "--steps", 3, 4, "--json").stdout)
        self.assertEqual(cold["common"]["status"], "independent_clock_alignment_missing")

        sidecar = self.trace.with_name("aligned.json")
        spec: dict = {"ranks": [{"database": path.name, "rank": rank, "clock": {
            "pid": 42 + rank, "card": 4 + rank, "origin_ns": BASE, "vertices": [[0, 0]],
            "device_window_ns": [BASE, END], "marker_stream_id": 6}} for rank, path in enumerate((self.trace, peer))]}
        sidecar.write_text(json.dumps(spec))
        result = subprocess.run([sys.executable, "-B", str(SCRIPT), "--aligned", str(sidecar), "--phase", "forward=example.forward",
                                 "--phase", "backward=example.backward", "--json"], text=True, capture_output=True, check=True)
        report = json.loads(result.stdout)
        self.assertEqual(report["common"]["status"], "calibrated_bounds")
        # Both ranks have the same three effective spans: [0,210us), [3,3.04ms), [199.8,200ms).
        self.assertEqual(report["common"]["no_recorded_effective_task_bounds_ns"], [199_550_000, 199_550_000])
        for rank in report["ranks"]:
            host = rank["host"]
            self.assertEqual(host["phases"]["forward"]["device_overlap_bounds_ns"]["short_gaps"], [70_000, 70_000])
            self.assertEqual(host["phases"]["backward"]["calls"][0]["overlapping_allreduce_envelopes_upper_bound"], 1)
            self.assertEqual(host["phases"]["forward"]["calls"][0]["overlapping_allreduce_envelopes_upper_bound"], 0)
            self.assertEqual(host["phases"]["forward"]["calls"][0]["same_thread_api_overlap_ns"]["synchronize"], 18_000)
            attr = host["main_stream_attribution"]
            self.assertEqual(host["runtime_launches_by_stream"]["3"], {"all_lower_bound": 2, "short_lower_bound": 1})
            self.assertEqual(attr["gap_splits"]["all"]["attributed_gaps"], 2)
            witness = next(row for row in attr["longest_examples"] if row["device_gap_ns"][0] == BASE + 90_000)
            self.assertEqual(witness["bounds_host_ns"]["before_enqueue"], [20_000, 25_000])
            self.assertEqual(witness["bounds_host_ns"]["after_enqueue"], [35_000, 40_000])
            self.assertEqual(witness["bounds_host_ns"]["after_launch"], [25_000, 30_000])
            self.assertEqual(witness["same_tid_sync_overlap_ns"], [18_000, 18_000])

        spec["ranks"][1]["clock"]["pid"] = 42
        sidecar.write_text(json.dumps(spec))
        invalid = subprocess.run([sys.executable, "-B", str(SCRIPT), "--aligned", str(sidecar), "--json"],
                                 text=True, capture_output=True, check=False)
        self.assertNotEqual(invalid.returncode, 0)
        self.assertEqual(invalid.stdout, "")

    def test_gap_sync_bounds_keep_possible_host_window_edges(self):
        with closing(sqlite3.connect(self.trace)) as db, db:
            db.execute("UPDATE TASK SET startNs=?,endNs=? WHERE globalTaskId=4", (BASE + 250_000, BASE + 310_000))
        sidecar = self.trace.with_name("aligned.json")
        clock = {"pid": 42, "card": 4, "origin_ns": BASE, "device_window_ns": [BASE, END], "marker_stream_id": 6}
        command = [sys.executable, "-B", str(SCRIPT), "--aligned", str(sidecar), "--json"]
        for vertices, overlap, sync_count in [([[0, 0]], [18_000, 18_000], 1),
                                              ([[-110_000, 0], [110_000, 0]], [0, 18_000], 0)]:
            sidecar.write_text(json.dumps({"ranks": [{"database": self.trace.name, "rank": 0, "clock": dict(clock, vertices=vertices)}]}))
            row, = json.loads(subprocess.check_output(command))["ranks"]
            host = row["host"]
            witness = next(item for item in host["main_stream_attribution"]["longest_examples"]
                           if item["device_gap_ns"] == [BASE + 90_000, BASE + 250_000])
            self.assertEqual(host["recorded_calls"]["synchronize"]["count"], sync_count)
            self.assertEqual(witness["same_tid_sync_overlap_ns"], overlap)

    def test_phase_overlap_does_not_relabel_clipped_long_gap(self):
        lo = END - 200_000
        with closing(sqlite3.connect(self.trace)) as db, db:
            db.execute("INSERT INTO PYTORCH_API VALUES (?,?,?,0,11,50001)", (lo, lo + 100_000, TID))
        sidecar = self.trace.with_name("aligned.json")
        for start, long_ns, edge_ns in [(BASE, 100_000, 0), (lo, 0, 100_000)]:
            clock = {"pid": 42, "card": 4, "origin_ns": BASE, "device_window_ns": [start, END], "vertices": [[0, 0]]}
            sidecar.write_text(json.dumps({"ranks": [{"database": self.trace.name, "clock": clock}]}))
            row, = json.loads(subprocess.check_output([sys.executable, "-B", str(SCRIPT), "--aligned", str(sidecar),
                                                       "--phase", "forward=example.forward", "--json"]))["ranks"]
            overlap = row["host"]["phases"]["forward"]["calls"][-1]["device_overlap_bounds_ns"]
            self.assertEqual(overlap["short_gaps"], [0, 0])
            self.assertEqual(overlap["long_gaps"], [long_ns, long_ns])
            self.assertEqual(overlap["main_no_kernel"], [100_000, 100_000])
            self.assertEqual(overlap["window_edge_gaps"], [edge_ns, edge_ns])

    def test_fit_and_reject_shifted_heldout_marker(self):
        with sqlite3.connect(self.trace) as db:
            markers = [("start", BASE - 90_000, 15_000), ("middle", BASE + 40_000_000, 15_000_000),
                       ("end", END + 20_000, 15_000)]
            for group, (name, point, space) in enumerate(markers):
                for i in range(5):
                    idx, a = 1000 + 5 * group + i, point + i * space
                    db.execute("INSERT INTO STRING_IDS VALUES (?,?)", (idx, f"tool.clock.{name}.{i}"))
                    db.execute("INSERT INTO PYTORCH_API VALUES (?,?,?,0,?,50001)", (a - 4_000, a + 6_000, TID, idx))
                    db.execute("INSERT INTO TASK VALUES (?,?,?,11,1,?,42,4)", (idx, a, a + 2_000, idx))
                    db.execute("INSERT INTO CANN_API VALUES (?,?,?,?,14)", (a - 2_000, a - 1_000, TID + 1, idx))
                    db.execute("INSERT INTO CANN_API VALUES (?,?,?,?,13)", (a + 1_000, a + 4_000, TID, 2 * idx))
        db.close()
        row, = json.loads(self.cli("--clock-markers", "tool.clock", "--json").stdout)["ranks"]
        self.assertEqual(row["window_ns"], [BASE - 28_000, END + 20_000])
        self.assertEqual(row["excluded_streams"], [11])
        self.assertEqual((row["clock"]["fit_count"], row["clock"]["heldout_count"]), (9, 6))
        with sqlite3.connect(self.trace) as db:
            db.execute("UPDATE PYTORCH_API SET startNs=startNs+5000000,endNs=endNs+5000000 WHERE name=1006")
            db.execute("UPDATE CANN_API SET startNs=startNs+5000000,endNs=endNs+5000000 WHERE connectionId IN (1006,2012)")
        db.close()
        result = self.cli("--clock-markers", "tool.clock", check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("No increasing clock map satisfies the causal witnesses", result.stderr)

    def test_draw_report(self):
        stats = self.trace.with_name("stats.json")
        svg = stats.with_suffix(".svg")
        stats.write_text(self.cli("--steps", 3, 4, "--json").stdout)
        subprocess.run([sys.executable, "-B", str(PLOT), str(stats), "--title", "A & B", "--output", str(svg)], check=True)
        labels = "\n".join(ElementTree.parse(svg).getroot().itertext())
        self.assertIn("A & B", labels)
        self.assertIn("D4 · S3", labels)
        self.assertIn("No-kernel time by gap length (ms)", labels)
        self.assertIn("Recorded host intervals (ms)", labels)


if __name__ == "__main__":
    outcome = unittest.main(exit=False).result
    if not outcome.wasSuccessful():
        raise SystemExit(1)
    print(f"PASS: {outcome.testsRun} Ascend trace report and plot tests")
