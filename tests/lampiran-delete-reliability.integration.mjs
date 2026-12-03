// Run after `bun run build` with TEST_DATABASE_ADMIN_URL set to a local PostgreSQL
// connection with CREATEDB permission. Only an isolated temporary database & temp storage dir are used.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "pg";
import { SignJWT } from "jose";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PDF_BYTES = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Title (Delete Reliability Integration) >>\nendobj\n", "utf8");

test("attachment delete reliability (10 scenarios) with real HTTP, Prisma, PostgreSQL & local storage", { timeout: 180_000 }, async (t) => {
  assert.ok(
    process.env.TEST_DATABASE_ADMIN_URL,
    "Set TEST_DATABASE_ADMIN_URL explicitly; the application database is never a test target.",
  );
  const url = new URL(process.env.TEST_DATABASE_ADMIN_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Only local PostgreSQL is supported.");
  assert.ok(fs.existsSync(path.join(root, ".next/BUILD_ID")), "Run bun run build first.");

  const database = "fti_lampiran_del_test_" + randomUUID().replaceAll("-", "");
  const admin = new Client({ connectionString: url.toString() });
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "fti-delrel-log-"));
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "fti-delrel-storage-"));
  const logFd = fs.openSync(path.join(logDir, "server.log"), "w", 0o600);
  let db, blocker, server, serverClosed, created = false;

  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database}`);
    created = true;

    url.pathname = "/" + database;
    db = new Client({ connectionString: url.toString() });
    await db.connect();

    const migrationsDir = path.join(root, "prisma/migrations");
    for (const name of fs.readdirSync(migrationsDir).filter((n) => /^\d/.test(n)).sort()) {
      await db.query(fs.readFileSync(path.join(migrationsDir, name, "migration.sql"), "utf8"));
    }

    for (const [id, role] of [
      ["admin", "ADMIN"],
      ["tech", "TEKNISI"],
      ["univ", "UNIVERSITAS"],
    ]) {
      await db.query(
        `INSERT INTO users (id, name, email, password, role, "statusVerifikasi", "updatedAt")
         VALUES ($1, $1, $2, 'TEST_HASH_MUST_NOT_BE_RETURNED', $3, 'APPROVED', now())`,
        [id, `${id}@example.test`, role],
      );
    }

    const portProbe = net.createServer();
    await new Promise((resolve) => portProbe.listen(0, "127.0.0.1", resolve));
    const port = portProbe.address().port;
    await new Promise((resolve) => portProbe.close(resolve));

    const secret = randomUUID();
    const cronSecret = randomUUID();
    server = spawn(
      process.execPath,
      [path.join(root, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)],
      {
        cwd: root,
        env: {
          ...process.env,
          DATABASE_URL: url.toString(),
          JWT_SECRET: secret,
          CRON_SECRET: cronSecret,
          STORAGE_DRIVER: "local",
          STORAGE_LOCAL_ROOT: storageDir,
        },
        stdio: ["ignore", logFd, logFd],
      },
    );
    serverClosed = once(server, "close");

    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 120; i++) {
      assert.equal(server.exitCode, null, "Test server exited; inspect " + logDir);
      try {
        if ((await fetch(base + "/api/me")).status === 401) {
          ready = true;
          break;
        }
      } catch {
        // server starting
      }
      await pause(100);
    }
    assert.ok(ready, "Test server did not become ready; inspect " + logDir);

    const cookies = {};
    for (const id of ["admin", "tech", "univ"]) {
      cookies[id] =
        "fti_session=" +
        (await new SignJWT({ id, sessionVersion: 0 })
          .setProtectedHeader({ alg: "HS256" })
          .setIssuedAt()
          .setExpirationTime("10m")
          .sign(new TextEncoder().encode(secret)));
    }

    const send = (method, route, { body, actor = "admin", headers = {} } = {}) =>
      fetch(base + route, {
        method,
        headers: {
          ...(actor ? { cookie: cookies[actor] } : {}),
          ...headers,
        },
        body,
        signal: AbortSignal.timeout(15_000),
      });

    async function createExpenseWithPdf(judul) {
      const fd = new FormData();
      fd.set("judul", judul);
      fd.set("nominal", "500000");
      fd.set("tanggal", "2026-12-02");
      fd.set("jenis", "MAINTENANCE");
      fd.append("nota", new File([PDF_BYTES], `${judul.replace(/\s+/g, "-")}.pdf`, { type: "application/pdf" }));
      const res = await send("POST", "/api/pengeluaran", { body: fd, actor: "admin" });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.lampiran.length, 1);
      const attId = data.lampiran[0].id;
      const row = (await db.query(`SELECT id, "storageKey", status FROM lampiran_pengeluaran WHERE id = $1`, [attId]))
        .rows[0];
      assert.ok(row, "Lampiran row must exist in PostgreSQL");
      const diskPath = path.join(storageDir, ...row.storageKey.split("/"));
      assert.ok(fs.existsSync(diskPath), "Physical file must exist on disk");
      return { pengeluaranId: data.id, attachmentId: attId, storageKey: row.storageKey, diskPath };
    }

    async function countDeleteLogs(attachmentId) {
      const res = await db.query(
        `SELECT COUNT(*)::int AS c FROM log_aktivitas WHERE aksi = 'DELETE' AND detail LIKE $1`,
        [`%${attachmentId}%`],
      );
      return res.rows[0].c;
    }

    // -------------------------------------------------------------------------
    // Skenario 1: Penghapusan object dan metadata berhasil penuh
    // -------------------------------------------------------------------------
    await t.test("Skenario 1: Penghapusan object dan metadata berhasil penuh", async () => {
      const { pengeluaranId, attachmentId, diskPath } = await createExpenseWithPdf("Skenario 1");
      const res = await send("DELETE", `/api/lampiran/${attachmentId}`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.deleted, true);
      assert.equal(body.id, attachmentId);
      assert.equal(JSON.stringify(body).includes("storageKey"), false);

      assert.equal(fs.existsSync(diskPath), false, "File fisik harus terhapus");
      const rows = (await db.query(`SELECT * FROM lampiran_pengeluaran WHERE id = $1`, [attachmentId])).rows;
      assert.equal(rows.length, 0, "Metadata DB harus terhapus");
      const expRows = (await db.query(`SELECT id FROM pengeluaran WHERE id = $1`, [pengeluaranId])).rows;
      assert.equal(expRows.length, 1, "Pengeluaran induk harus tetap utuh");
      assert.equal(await countDeleteLogs(attachmentId), 1, "Harus tercatat 1 LogAktivitas DELETE");
    });

    // -------------------------------------------------------------------------
    // Skenario 2 & 5 (Bagian A): Storage gagal menghapus object -> PENDING_DELETE -> Retry bersih
    // -------------------------------------------------------------------------
    await t.test("Skenario 2 & 5: Storage gagal hapus -> PENDING_DELETE -> retry via cleanup berhasil bersih", async () => {
      const { pengeluaranId, attachmentId, diskPath } = await createExpenseWithPdf("Skenario 2");

      // Simulasikan kegagalan fs.unlink yang deterministik: ganti file sementara dengan direktori non-kosong
      const backupPath = diskPath + ".bak";
      fs.renameSync(diskPath, backupPath);
      fs.mkdirSync(diskPath);
      fs.writeFileSync(path.join(diskPath, "blocker.txt"), "simulate-unlink-error");

      try {
        const res = await send("DELETE", `/api/lampiran/${attachmentId}`);
        assert.equal(res.status, 502);
        const body = await res.json();
        assert.equal(body.retryable, true);
        assert.equal(body.code, "STORAGE_DELETE_FAILED");
        assert.equal(body.status, "PENDING_DELETE");
        assert.equal(JSON.stringify(body).includes("storageKey"), false);

        // Metadata masih ada dengan status PENDING_DELETE & deleteError
        const row = (
          await db.query(
            `SELECT status, "deleteError", "deleteAttempts" FROM lampiran_pengeluaran WHERE id = $1`,
            [attachmentId],
          )
        ).rows[0];
        assert.equal(row.status, "PENDING_DELETE");
        assert.match(row.deleteError, /^STORAGE_DELETE_FAILED/);
        assert.equal(row.deleteAttempts, 1);

        // Pengguna tidak dapat melihat atau mengunduh lampiran PENDING_DELETE
        assert.equal((await send("GET", `/api/lampiran/${attachmentId}`)).status, 404);
        const expRes = await send("GET", `/api/pengeluaran/${pengeluaranId}`);
        assert.equal((await expRes.json()).lampiran.length, 0);
      } finally {
        // Pulihkan file fisik di path semula agar retry dapat menghapusnya
        fs.rmSync(diskPath, { recursive: true, force: true });
        fs.renameSync(backupPath, diskPath);
      }

      assert.ok(fs.existsSync(diskPath), "File fisik kembali ada sebelum retry");

      // Jalankan retry melalui endpoint cleanup ADMIN
      const cleanupRes = await send("POST", "/api/lampiran/cleanup");
      assert.equal(cleanupRes.status, 200);
      const summary = await cleanupRes.json();
      assert.equal(summary.scanned, 1);
      assert.equal(summary.deleted, 1);
      assert.equal(summary.failed, 0);
      assert.equal(JSON.stringify(summary).includes("storageKey"), false);

      assert.equal(fs.existsSync(diskPath), false, "File fisik harus sudah terhapus pasca-retry");
      assert.equal(
        (await db.query(`SELECT id FROM lampiran_pengeluaran WHERE id = $1`, [attachmentId])).rows.length,
        0,
        "Metadata harus terhapus pasca-retry",
      );
      assert.equal(await countDeleteLogs(attachmentId), 1, "LogAktivitas tidak boleh ganda saat retry");
    });

    // -------------------------------------------------------------------------
    // Skenario 3 & 6: Storage berhasil hapus object, transaksi finalisasi DB gagal -> retry saat file sudah hilang
    // -------------------------------------------------------------------------
    await t.test("Skenario 3 & 6: Storage hapus object, DB finalize gagal -> retry idempotent saat file sudah tidak ada", async () => {
      const { pengeluaranId, attachmentId, diskPath } = await createExpenseWithPdf("Skenario 3");

      // Pasang trigger PostgreSQL untuk menggagalkan DELETE pada lampiran_pengeluaran (Fase 3)
      await db.query(`
        CREATE OR REPLACE FUNCTION fail_lampiran_finalize() RETURNS trigger AS $$
        BEGIN
          IF OLD.id = '${attachmentId}' THEN
            RAISE EXCEPTION 'SIMULATED_DB_FINALIZE_ERROR';
          END IF;
          RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER trg_fail_lampiran_finalize
          BEFORE DELETE ON lampiran_pengeluaran
          FOR EACH ROW EXECUTE FUNCTION fail_lampiran_finalize();
      `);

      try {
        const res = await send("DELETE", `/api/lampiran/${attachmentId}`);
        assert.equal(res.status, 500);
        const body = await res.json();
        assert.equal(body.retryable, true);
        assert.equal(body.code, "DB_FINALIZE_FAILED");
        assert.equal(body.status, "PENDING_DELETE");

        // File fisik SUDAH terhapus oleh Fase 2, tetapi baris DB tetap PENDING_DELETE (bukan ACTIVE)
        assert.equal(fs.existsSync(diskPath), false, "Object fisik sudah tidak ada di disk");
        const row = (
          await db.query(
            `SELECT status, "deleteError", "deleteAttempts" FROM lampiran_pengeluaran WHERE id = $1`,
            [attachmentId],
          )
        ).rows[0];
        assert.equal(row.status, "PENDING_DELETE");
        assert.match(row.deleteError, /^DB_FINALIZE_FAILED/);
        assert.equal(row.deleteAttempts, 1);

        // Endpoint baca tidak menampilkan broken link
        assert.equal((await send("GET", `/api/lampiran/${attachmentId}`)).status, 404);
        const expData = await (await send("GET", `/api/pengeluaran/${pengeluaranId}`)).json();
        assert.equal(expData.lampiran.length, 0);
      } finally {
        await db.query(`DROP TRIGGER IF EXISTS trg_fail_lampiran_finalize ON lampiran_pengeluaran`);
        await db.query(`DROP FUNCTION IF EXISTS fail_lampiran_finalize()`);
      }

      // Skenario 6: Object sudah tidak ada di disk ketika retry dijalankan (uji lewat cron endpoint)
      assert.equal(fs.existsSync(diskPath), false);
      const cronRes = await fetch(base + "/api/cron/purge-expired", {
        headers: { authorization: `Bearer ${cronSecret}` },
      });
      assert.equal(cronRes.status, 200);
      const cronBody = await cronRes.json();
      assert.equal(cronBody.attachmentCleanup.scanned, 1);
      assert.equal(cronBody.attachmentCleanup.deleted, 1);
      assert.equal(cronBody.attachmentCleanup.failed, 0);

      assert.equal(
        (await db.query(`SELECT id FROM lampiran_pengeluaran WHERE id = $1`, [attachmentId])).rows.length,
        0,
        "Metadata PENDING_DELETE harus bersih pasca-retry",
      );
      assert.equal(await countDeleteLogs(attachmentId), 1, "LogAktivitas tetap tepat 1");
    });

    // -------------------------------------------------------------------------
    // Skenario 4: Pencatatan LogAktivitas gagal -> rollback Fase 1, status tetap ACTIVE, file fisik utuh
    // -------------------------------------------------------------------------
    await t.test("Skenario 4: LogAktivitas gagal -> transaksi rollback, status ACTIVE, file utuh & dapat diunduh", async () => {
      const { attachmentId, diskPath } = await createExpenseWithPdf("Skenario 4");

      await db.query(`
        CREATE OR REPLACE FUNCTION fail_log_insert() RETURNS trigger AS $$
        BEGIN
          IF NEW.aksi = 'DELETE' AND NEW.detail LIKE '%${attachmentId}%' THEN
            RAISE EXCEPTION 'SIMULATED_LOG_INSERT_ERROR';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER trg_fail_log_insert
          BEFORE INSERT ON log_aktivitas
          FOR EACH ROW EXECUTE FUNCTION fail_log_insert();
      `);

      try {
        const res = await send("DELETE", `/api/lampiran/${attachmentId}`);
        assert.equal(res.status, 500);
      } finally {
        await db.query(`DROP TRIGGER IF EXISTS trg_fail_log_insert ON log_aktivitas`);
        await db.query(`DROP FUNCTION IF EXISTS fail_log_insert()`);
      }

      // Status kembali ACTIVE, deleteAttempts = 0, file fisik masih utuh
      const row = (
        await db.query(
          `SELECT status, "deleteRequestedAt", "deleteAttempts" FROM lampiran_pengeluaran WHERE id = $1`,
          [attachmentId],
        )
      ).rows[0];
      assert.equal(row.status, "ACTIVE");
      assert.equal(row.deleteRequestedAt, null);
      assert.equal(row.deleteAttempts, 0);
      assert.equal(await countDeleteLogs(attachmentId), 0);
      assert.ok(fs.existsSync(diskPath), "File fisik tidak boleh tersentuh bila LogAktivitas gagal");

      // File masih bisa diunduh penuh
      const getRes = await send("GET", `/api/lampiran/${attachmentId}`);
      assert.equal(getRes.status, 200);
      const downloaded = Buffer.from(await getRes.arrayBuffer());
      assert.ok(downloaded.equals(PDF_BYTES));
    });

    // -------------------------------------------------------------------------
    // Skenario 7: Dua request penghapusan bersamaan dengan deterministic PostgreSQL row-lock barrier
    // -------------------------------------------------------------------------
    await t.test("Skenario 7: Dua request hapus bersamaan (true overlap via PostgreSQL FOR UPDATE barrier)", async () => {
      const { attachmentId, diskPath } = await createExpenseWithPdf("Skenario 7");

      blocker = new Client({ connectionString: url.toString() });
      await blocker.connect();
      await blocker.query("BEGIN");
      await blocker.query(`SELECT id FROM lampiran_pengeluaran WHERE id = $1 FOR UPDATE`, [attachmentId]);

      const req1 = send("DELETE", `/api/lampiran/${attachmentId}`);
      const req2 = send("DELETE", `/api/lampiran/${attachmentId}`);

      // Tunggu sampai kedua query UPDATE benar-benar menunggu row lock di PostgreSQL
      let waitingCount = 0;
      for (let i = 0; i < 60; i++) {
        const waitRes = await db.query(
          `SELECT COUNT(*)::int AS c FROM pg_stat_activity
           WHERE datname = $1 AND state = 'active' AND wait_event_type = 'Lock'
             AND query LIKE '%lampiran_pengeluaran%'`,
          [database],
        );
        waitingCount = waitRes.rows[0].c;
        if (waitingCount >= 2) break;
        await pause(50);
      }
      assert.ok(waitingCount >= 2, `Harapkan 2 transaksi menunggu row lock, aktual: ${waitingCount}`);

      // Lepas barrier secara serentak
      await blocker.query("COMMIT");
      await blocker.end();
      blocker = null;

      const [res1, res2] = await Promise.all([req1, req2]);
      const statuses = [res1.status, res2.status].sort((a, b) => a - b);

      assert.equal(statuses[0], 200, `Satu request harus sukses (200), aktual: ${JSON.stringify(statuses)}`);
      assert.ok(
        [404, 409].includes(statuses[1]),
        `Request kedua harus ditolak bersih (409 atau 404), aktual: ${JSON.stringify(statuses)}`,
      );
      assert.equal(fs.existsSync(diskPath), false, "File fisik harus terhapus");
      assert.equal(
        (await db.query(`SELECT id FROM lampiran_pengeluaran WHERE id = $1`, [attachmentId])).rows.length,
        0,
        "Metadata harus terhapus",
      );
      assert.equal(await countDeleteLogs(attachmentId), 1, "Hanya boleh ada tepat 1 LogAktivitas DELETE");
    });

    // -------------------------------------------------------------------------
    // Skenario 8: Pengguna belum login (unauthenticated) -> 401
    // -------------------------------------------------------------------------
    await t.test("Skenario 8: Pengguna belum login ditolak 401 tanpa mengubah DB atau storage", async () => {
      const { pengeluaranId, attachmentId, diskPath } = await createExpenseWithPdf("Skenario 8");

      const r1 = await send("DELETE", `/api/lampiran/${attachmentId}`, { actor: null });
      const r2 = await send("DELETE", `/api/pengeluaran/${pengeluaranId}/nota`, {
        actor: null,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentId }),
      });
      const r3 = await send("POST", "/api/lampiran/cleanup", { actor: null });

      assert.deepEqual([r1.status, r2.status, r3.status], [401, 401, 401]);
      assert.ok(fs.existsSync(diskPath));
      const row = (await db.query(`SELECT status FROM lampiran_pengeluaran WHERE id = $1`, [attachmentId])).rows[0];
      assert.equal(row.status, "ACTIVE");
    });

    // -------------------------------------------------------------------------
    // Skenario 9: Role selain ADMIN (TEKNISI, UNIVERSITAS) -> 403
    // -------------------------------------------------------------------------
    await t.test("Skenario 9: Role non-ADMIN ditolak 403 tanpa mengubah DB atau storage", async () => {
      const { pengeluaranId, attachmentId, diskPath } = await createExpenseWithPdf("Skenario 9");

      for (const actor of ["tech", "univ"]) {
        const r1 = await send("DELETE", `/api/lampiran/${attachmentId}`, { actor });
        const r2 = await send("DELETE", `/api/pengeluaran/${pengeluaranId}/nota`, {
          actor,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ attachmentId }),
        });
        const r3 = await send("POST", "/api/lampiran/cleanup", { actor });
        assert.deepEqual([r1.status, r2.status, r3.status], [403, 403, 403]);
      }

      assert.ok(fs.existsSync(diskPath));
      const row = (await db.query(`SELECT status FROM lampiran_pengeluaran WHERE id = $1`, [attachmentId])).rows[0];
      assert.equal(row.status, "ACTIVE");
    });

    // -------------------------------------------------------------------------
    // Skenario 10: ADMIN mencoba menghapus lampiran milik resource yang tidak sesuai -> 404
    // -------------------------------------------------------------------------
    await t.test("Skenario 10: ADMIN hapus lampiran milik pengeluaran lain / ID tidak ada -> 404", async () => {
      const expA = await createExpenseWithPdf("Skenario 10A");
      const expB = await createExpenseWithPdf("Skenario 10B");

      const rMismatch = await send("DELETE", `/api/pengeluaran/${expA.pengeluaranId}/nota`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentId: expB.attachmentId }),
      });
      assert.equal(rMismatch.status, 404);

      const rMissing = await send("DELETE", "/api/lampiran/non-existent-attachment-id");
      assert.equal(rMissing.status, 404);

      // Lampiran milik expB tetap ACTIVE & file fisik tetap utuh
      assert.ok(fs.existsSync(expB.diskPath));
      const rowB = (
        await db.query(`SELECT status FROM lampiran_pengeluaran WHERE id = $1`, [expB.attachmentId])
      ).rows[0];
      assert.equal(rowB.status, "ACTIVE");
      assert.equal(await countDeleteLogs(expB.attachmentId), 0);
    });
  } finally {
    if (blocker) {
      await blocker.query("ROLLBACK").catch(() => {});
      await blocker.end().catch(() => {});
    }
    if (server && server.exitCode === null) {
      server.kill("SIGTERM");
      await Promise.race([serverClosed, pause(5_000)]);
      if (server.exitCode === null) server.kill("SIGKILL");
    }
    fs.closeSync(logFd);
    await db?.end().catch(() => {});
    if (created) {
      await admin
        .query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [
          database,
        ])
        .catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS ${database}`).catch(() => {});
    }
    await admin.end().catch(() => {});
    fs.rmSync(storageDir, { recursive: true, force: true });
    fs.rmSync(logDir, { recursive: true, force: true });
  }
});
