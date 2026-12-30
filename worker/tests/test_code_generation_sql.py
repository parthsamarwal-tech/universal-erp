import concurrent.futures
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "migrations" / "0022_universal_code_generation.sql"

class CodeGenerationSqlTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = str(Path(self.tmp.name) / "codes.sqlite")
        with sqlite3.connect(self.db) as conn:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("CREATE TABLE tenants (id TEXT PRIMARY KEY)")
            conn.executemany("INSERT INTO tenants(id) VALUES (?)", [("tenant-a",), ("tenant-b",)])
            conn.executescript(MIGRATION.read_text(encoding="utf-8"))

    def tearDown(self):
        self.tmp.cleanup()

    def allocate(self, tenant, entity="student", scope="all"):
        # Mirrors the Worker's single-statement D1 atomic allocator.
        with sqlite3.connect(self.db, timeout=20, isolation_level=None) as conn:
            conn.execute("PRAGMA busy_timeout=20000")
            row = conn.execute(
                """INSERT INTO code_generation_sequences
                   (tenant_id, entity_key, scope_key, next_value)
                   VALUES (?, ?, ?, 2)
                   ON CONFLICT(tenant_id, entity_key, scope_key)
                   DO UPDATE SET next_value=code_generation_sequences.next_value+1,
                     updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                   RETURNING next_value-1 AS allocated""",
                (tenant, entity, scope),
            ).fetchone()
            return row[0]

    def reserve(self, tenant, entity, scope, sequence, code):
        with sqlite3.connect(self.db) as conn:
            conn.execute(
                """INSERT INTO generated_codes
                   (id,tenant_id,entity_key,scope_key,sequence_value,code,record_id,status,reserved_by)
                   VALUES (?,?,?,?,?,?,?,'assigned',?)""",
                (f"{tenant}-{entity}-{scope}-{sequence}", tenant, entity, scope,
                 sequence, code, f"record-{sequence}", "test-user"),
            )

    def test_tenant_scoped_sequences_are_independent(self):
        self.assertEqual(self.allocate("tenant-a"), 1)
        self.assertEqual(self.allocate("tenant-a"), 2)
        self.assertEqual(self.allocate("tenant-b"), 1)

    def test_same_code_is_allowed_across_tenants_but_not_within_tenant_entity(self):
        self.reserve("tenant-a", "student", "all", 1, "STU-000001")
        self.reserve("tenant-b", "student", "all", 1, "STU-000001")
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("tenant-a", "student", "all", 2, "STU-000001")

    def test_sequence_value_cannot_be_reserved_twice_in_same_scope(self):
        self.reserve("tenant-a", "student", "all", 1, "STU-000001")
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("tenant-a", "student", "all", 1, "STU-OTHER")

    def test_concurrent_allocations_are_unique_and_gap_free(self):
        count = 32
        barrier = threading.Barrier(count)
        def task(_):
            barrier.wait(timeout=15)
            return self.allocate("tenant-a", "invoice", "2026")
        with concurrent.futures.ThreadPoolExecutor(max_workers=count) as pool:
            values = list(pool.map(task, range(count)))
        self.assertEqual(sorted(values), list(range(1, count + 1)))

    def test_scope_and_entity_have_independent_sequences(self):
        self.assertEqual(self.allocate("tenant-a", "student", "all"), 1)
        self.assertEqual(self.allocate("tenant-a", "employee", "all"), 1)
        self.assertEqual(self.allocate("tenant-a", "student", "2026"), 1)

if __name__ == "__main__":
    unittest.main(verbosity=2)
