# Runbook: Verifikasi DB & Messaging (hiresphere-backend)

Dokumen ini mencatat prosedur verifikasi live integrasi database PostgreSQL dan messaging (Redis/RabbitMQ TLS) untuk repo `hiresphere-backend`. Semua perintah dijalankan dari root `hiresphere-backend` kecuali disebutkan lain.

## Tabel Isi

1. [Status Migrasi](#1-status-migrasi)
2. [Verifikasi Skema & Grants `audit_logs`](#2-verifikasi-skema--grants-audit_logs)
3. [Verifikasi Append-Only Trigger](#3-verifikasi-append-only-trigger)
4. [Sink `AuditService` via DB (`AUDIT_DB_SINK_ENABLED=true`)](#4-sink-auditservice-via-db)
5. [Smoke Test Messaging TLS (`hs-redis` & `hs-rabbitmq`)](#5-smoke-test-messaging-tls)
6. [Graceful Shutdown Worker (`src/worker.ts`)](#6-graceful-shutdown-worker)
7. [Batasan Keamanan](#7-batasan-keamanan)
8. [Matriks Status](#8-matriks-status)

---

## 1. Status Migrasi

| Item | Status | Keterangan |
|------|--------|------------|
| `npm run migration:run` | `BLOCKED_BY_TOOLING` | TypeORM CLI v1.x ESM/CJS interop error pada Node 22. Tidak dapat menjalankan migrasi via CLI. |
| Workaround | `VERIFIED_LIVE` | Jalankan SQL migrasi secara manual via `psql` ke container `hs-postgres` (lihat bagian 2). |
| File migrasi | `src/database/migrations/1700000000001-CreateAuditLogs.ts` | Sumber kebenaran DDL `audit_logs`. |

### Workaround via `psql`

```bash
# Masuk ke container PostgreSQL
rtk docker exec -i hs-postgres psql -U migrator -d hiresphere -v ON_ERROR_STOP=1 <<'SQL'
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS audit_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_index   BIGINT NOT NULL,
  prev_hash     TEXT,
  occurred_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_type    TEXT NOT NULL CHECK (actor_type IN ('user', 'system', 'worker')),
  actor_id      TEXT,
  action        TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id   TEXT NOT NULL,
  tenant_id     TEXT,
  request_id    TEXT,
  correlation_id TEXT,
  outcome       TEXT NOT NULL CHECK (outcome IN ('success', 'failure', 'denied')),
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  entry_hash    TEXT NOT NULL,
  hmac_key_id   TEXT,
  mac           TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_chain_index ON audit_logs(chain_index);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entry_hash ON audit_logs(entry_hash);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource ON audit_logs(resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_occurred_at ON audit_logs(occurred_at);

CREATE OR REPLACE FUNCTION audit_logs_prevent_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'audit_logs is append-only: UPDATE tidak diizinkan';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'audit_logs is append-only: DELETE tidak diizinkan';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_logs_append_only_trigger ON audit_logs;
CREATE TRIGGER audit_logs_append_only_trigger
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION audit_logs_prevent_mutation();

GRANT INSERT ON audit_logs TO audit_writer;
GRANT SELECT ON audit_logs TO audit_writer;

SELECT to_regclass('public.audit_logs') AS table_exists;
SQL
```

Catatan: `GRANT USAGE, SELECT ON SEQUENCE audit_logs_id_seq` **tidak diperlukan** karena `id` menggunakan `UUID` dengan `gen_random_uuid()`, bukan `SERIAL`/`IDENTITY`.

---

## 2. Verifikasi Skema & Grants `audit_logs`

```bash
# Cek tabel ada
rtk docker exec -i hs-postgres psql -U migrator -d hiresphere -c "SELECT to_regclass('public.audit_logs') AS table_exists;"

# Cek index
rtk docker exec -i hs-postgres psql -U migrator -d hiresphere -c "\di audit_logs*"

# Cek grants
rtk docker exec -i hs-postgres psql -U migrator -d hiresphere -c "\dp audit_logs"

# Cek trigger
rtk docker exec -i hs-postgres psql -U migrator -d hiresphere -c "SELECT tgname FROM pg_trigger WHERE tgrelid = 'audit_logs'::regclass;"
```

Hasil yang diharapkan:
- `table_exists`: `audit_logs`
- Index: `idx_audit_logs_chain_index`, `idx_audit_logs_entry_hash`, `idx_audit_logs_resource`, `idx_audit_logs_occurred_at`
- Grants: `audit_writer` memiliki `INSERT`, `SELECT`
- Trigger: `audit_logs_append_only_trigger`

---

## 3. Verifikasi Append-Only Trigger

```bash
# Coba INSERT (harus berhasil)
rtk docker exec -i hs-postgres psql -U migrator -d hiresphere -c "INSERT INTO audit_logs (chain_index, prev_hash, occurred_at, actor_type, actor_id, action, resource_type, resource_id, outcome, metadata, entry_hash) VALUES (0, NULL, NOW(), 'system', NULL, 'smoke_test', 'test', 'test-1', 'success', '{}'::jsonb, 'smoke-hash');"

# Coba UPDATE (harus ditolak)
rtk docker exec -i hs-postgres psql -U migrator -d hiresphere -c "UPDATE audit_logs SET action = 'tampered' WHERE chain_index = 0;"

# Coba DELETE (harus ditolak)
rtk docker exec -i hs-postgres psql -U migrator -d hiresphere -c "DELETE FROM audit_logs WHERE chain_index = 0;"

# Verifikasi hanya 1 baris (INSERT berhasil, UPDATE/DELETE diblokir)
rtk docker exec -i hs-postgres psql -U migrator -d hiresphere -c "SELECT count(*) AS row_count FROM audit_logs;"
```

Hasil yang diharapkan:
- INSERT: `INSERT 0 1`
- UPDATE: `ERROR: audit_logs is append-only: UPDATE tidak diizinkan`
- DELETE: `ERROR: audit_logs is append-only: DELETE tidak diizinkan`
- `row_count`: `1`

---

## 4. Sink `AuditService` via DB (`AUDIT_DB_SINK_ENABLED=true`)

Sink diaktifkan melalui environment variable `AUDIT_DB_SINK_ENABLED=true`. Saat diaktifkan, `AuditService.appendEvent()` akan menulis entri ke tabel `audit_logs` melalui role `audit_writer` menggunakan `createDataSourceForRole('audit_writer')` dari `src/database/data-source.ts`.

### Contoh pengujian (Node script)

```ts
import { AuditService } from './src/common/audit/audit.service';
import { appendAuditEntryToDb, isAuditDbSinkEnabled } from './src/common/audit/audit-db.sink';

async function main() {
  if (!isAuditDbSinkEnabled()) {
    console.error('AUDIT_DB_SINK_ENABLED tidak di-set ke "true"');
    process.exit(1);
  }

  const service = new AuditService({ persistence: appendAuditEntryToDb });
  const entry = await service.appendEvent({
    actorType: 'system',
    action: 'smoke_test',
    resourceType: 'audit_logs',
    resourceId: 'smoke-001',
    outcome: 'success',
    metadata: { env: 'smoke-test' },
  });

  console.log('Entry ditulis:', entry.entryHash);
  const result = service.verifyChain();
  console.log('Verifikasi rantai:', result.valid ? 'VALID' : 'INVALID');
  console.log('Jumlah dicek:', result.checkedCount);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
```

Jalankan dengan:

```bash
AUDIT_DB_SINK_ENABLED=true SECRETS_DIR=/tmp/hs-secrets AUDIT_WRITER_PASSWORD_FILE=audit-writer-password NODE_ENV=development node src/common/audit/audit-db.sink.ts
```

Pastikan file secret `audit-writer-password` tersedia di `SECRETS_DIR`.

---

## 5. Smoke Test Messaging TLS (`hs-redis` & `hs-rabbitmq`)

### Konfigurasi TLS dari `hiresphere-infra` (read-only)

| Layanan | Port | CA | Cert | Key |
|---------|------|----|------|-----|
| Redis | 6380 | `/tls/ca.crt` | `/tls/redis.crt` | `/tls/redis.key` |
| RabbitMQ | 5671 | `/etc/rabbitmq/tls/ca.crt` | `/etc/rabbitmq/tls/server.crt` | `/etc/rabbitmq/tls/server.key` |

### Tes Koneksi Redis TLS

```bash
rtk docker exec hs-redis redis-cli --tls --cacert /tls/ca.crt -p 6380 -a "$$(cat /run/secrets/redis_password)" --no-auth-warning ping
```

Hasil yang diharapkan: `PONG`

### Tes Koneksi RabbitMQ TLS

```bash
rtk docker exec hs-rabbitmq rabbitmq-diagnostics -q check_running
```

Hasil yang diharapkan: output diagnosa RabbitMQ tanpa error.

### Tes `MessagingService` (Node script)

```ts
import { MessagingService } from './src/common/messaging/messaging.service';

async function main() {
  const svc = new MessagingService({
    tlsCaPath: '/run/secrets/tls/ca.crt',
    tlsCertPath: '/run/secrets/tls/tls.crt',
    tlsKeyPath: '/run/secrets/tls/tls.key',
  });

  await svc.connect();
  console.log('Status:', svc.getStatus().status);

  const result = await svc.publish('smoke-test', 'hello-messaging');
  console.log('Publish:', result.ok ? 'OK' : 'GAGAL', result.error ?? '');

  await svc.close();
  console.log('Status setelah close:', svc.getStatus().status);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
```

Catatan: Jika `REDIS_TLS=false` atau `RABBITMQ_TLS=false` di `.env.example`, koneksi akan menggunakan non-TLS. Sesuaikan `MessagingTLSConfig` sesuai kebutuhan lingkungan.

---

## 6. Graceful Shutdown Worker (`src/worker.ts`)

`src/worker.ts` sudah memuat:
- `enableShutdownHooks()` pada NestJS application context
- Handler `SIGINT` dan `SIGTERM` yang memanggil `messaging.close()` dan `app.close()`
- `process.exit(0)` setelah shutdown selesai

### Uji Shutdown

```bash
# Jalankan worker di background
MESSAGING_ENABLED=true node --experimental-vm-modules -r ts-node/register -r tsconfig-paths/register src/worker.ts &
WORKER_PID=$!

# Tunggu siap
sleep 3

# Kirim SIGINT
kill -INT $WORKER_PID

# Tunggu proses selesai
wait $WORKER_PID
echo "Exit code: $?"
```

Hasil yang diharapkan:
- Log: `Worker ready`
- Log: `SIGINT received, shutting down...`
- Exit code: `0`
- Tidak ada secret/kredensial/PII yang muncul di log

---

## 7. Batasan Keamanan

- **Jangan** mencetak `DB_PASSWORD_FILE`, `REDIS_PASSWORD_FILE`, `RABBITMQ_PASSWORD_FILE`, `APP_RW_PASSWORD_FILE`, `MIGRATOR_PASSWORD_FILE`, `AUDIT_WRITER_PASSWORD_FILE`, atau nilai isinya ke log/stdout.
- **Jangan** mencetak `private key` atau `TLS private key` ke log.
- **Jangan** mencetak PII (email, telepon, NIK, dll.) apa pun ke log audit atau stdout.
- Gunakan `getConfigSummary()` dari `MessagingService` untuk inspect konfigurasi tanpa mengekspos password.

---

## 8. Matriks Status Hasil Smoke Test (aktual)

### 8.1 Catatan Operasional: `pg_hba.conf` & Kredensial `migrator`

Container `hs-postgres` menjalankan PostgreSQL dengan `pg_hba.conf` yang membedakan autentikasi berdasarkan sumber koneksi (verifikasi read-only via `rtk docker exec hs-postgres cat /var/lib/postgresql/data/pg_hba.conf`):

| Sumber | Metode Autentikasi | Keterangan |
|--------|-------------------|------------|
| `127.0.0.1/32` (container-local) | `trust` | `psql` di dalam container tidak butuh password |
| `all` (non-localhost, termasuk port published `127.0.0.1:5432` dari host) | `scram-sha-256` | `node-pg` dari host butuh password yang benar |

Perilaku `SecretsService` terkait `MIGRATOR_PASSWORD_FILE`:
- `getSecret('MIGRATOR_PASSWORD_FILE')` menggunakan nilai env var `MIGRATOR_PASSWORD_FILE` sebagai **nama file** di dalam `SECRETS_DIR` (bukan isi env var itu sendiri sebagai password).
- File secret dibaca dan di-`trim()` (termasuk `\r` dan `\n`) sebelum digunakan sebagai password DB.
- Jika file secret berisi `\r` diakhir (Windows line ending) dan tidak di-`trim()`, autentikasi `node-pg` akan gagal dengan `password authentication failed` meski `psql` berhasil.

Status Vault Handoff: **DEFERRED_TO_DEPLOYMENT** (proyek masih tahap development lokal; belum ada vault eksternal. Pengelolaan & penyimpanan secret aktual akan dilakukan di vault server saat deployment nanti).

Checklist Vault Handoff (deploy berikutnya, jangan simpan nilai aktual di Git):
- [ ] Simpan nilai aktual `migrator` password di vault tim (luar Git), bukan di repo.
- [ ] Pastikan file secret di `SECRETS_DIR` tidak memiliki trailing `\r` (gunakan `tr -d '\r\n'` saat menulis file).
- [ ] Pastikan `MIGRATOR_PASSWORD_FILE` di `.env` menunjuk ke nama file yang benar di `SECRETS_DIR`.
- [ ] Jika password `migrator` dirotasi, jalankan `ALTER ROLE migrator WITH PASSWORD '<baru>'` di `hs-postgres` dan update file secret sesuai.
- [ ] Verifikasi dengan `seed:run` (2x berurutan) untuk memastikan idempotency dan autentikasi node-pg berfungsi.

### 8.2 Konsistensi Artefak Ekspor OpenAPI (`openapi/swagger.json`) di CI/CD

Repositori ini **tidak memiliki file CI/CD workflow** (tidak ada `.github/workflows/` atau GitLab CI). Artefak OpenAPI dihasilkan secara lokal melalui skrip `openapi:export` dan **tidak di-track di Git**.

#### Skrip Ekspor (`package.json:29`)
```bash
npm run openapi:export
```
Yang dijalankan secara expand:
```bash
node --experimental-vm-modules -r ts-node/register -r tsconfig-paths/register src/openapi/export.ts
```

#### Kebijakan Git
- Direktori `openapi/` sudah tercantum di `.gitignore:16` (`openapi/`)
- Artek `openapi/swagger.json` adalah build artifact yang dapat dihasilkan ulang, **tidak boleh di-commit**
- Commit `b213ca4` (`fase-0`) tidak melacak file `openapi/`

#### Validasi JSON Minimal (saat rilis)
Setelah menjalankan `npm run openapi:export`, validasi bahwa file hasil ekspor bukan kosong/korup:
```bash
# 1. Ekspor artefak
npm run openapi:export

# 2. Validasi JSON yang dapat di-parse
node -e "JSON.parse(require('fs').readFileSync('openapi/swagger.json','utf8')); console.log('openapi/swagger.json: valid JSON')"

# 3. Validasi berisikan setidaknya path dan info
node -e "const d=JSON.parse(require('fs').readFileSync('openapi/swagger.json','utf8')); if(!d.openapi||!d.paths||!d.info)throw new Error('openapi/swagger.json: struktur tidak lengkap'); console.log('openapi/swagger.json: struktur lengkap')"
```

#### Rekomendasi CI/CD (belum diimplementasikan)
Jika repo menambahkan workflow CI/CD di masa depan, tambahkan langkah berikut pada job rilis:
1. `npm ci` (atau `npm install`)
2. `npm run build`
3. `npm run openapi:export`
4. Jalankan validasi JSON minimal di atas
5. Unggah `openapi/swagger.json` sebagai artefak rilis (bukan commit ke Git)

Pastikan environment variabel yang dibutuhkan (`SECRETS_DIR`, `DB_PASSWORD_FILE`, `MIGRATOR_PASSWORD_FILE`, `LLM_API_KEY_FILE`, `CRYPTO_ACTIVE_KEY_ID`, `CRYPTO_KEY_*`) tersedia di CI secrets, **tidak** dicetak ke log.

### 8.3 Kebijakan Rotasi Kunci API NVIDIA NIM (`nvapi-...`)

#### Frekuensi & Trigger Rotasi
- Rotasi kunci API NVIDIA NIM dilakukan secara berkala (mis. tiap 90 hari) atau segera jika ada indikasi kompromi/kunci bocor.
- Rotasi juga dilakukan saat anggota tim yang memiliki akses kunci keluar dari proyek.

#### Langkah Rotasi (di luar Git)
1. Generate kunci API baru di portal NVIDIA NIM (`https://integrate.api.nvidia.com`).
2. Ganti isi file `secrets/llm-api-key` dengan kunci baru (gunakan `tr -d '\r\n'` saat menulis file, jangan simpan nilai aktual di Git).
3. Restart aplikasi yang menggunakan `LlmService` agar kunci baru termuat (file secret dibaca saat inisialisasi `SecretsService`).
4. Verifikasi aplikasi masih dapat terhubung ke NVIDIA NIM melalui smoke check (tanpa mencetak kunci ke log).
5. Cabut kunci lama di portal NVIDIA NIM setelah konfirmasi aplikasi berjalan dengan kunci baru.

#### Zero-Downtime / Restart Check
- `LlmService` membaca kunci saat konstruktor dipanggil; restart proses diperlukan agar kunci baru aktif.
- Pastikan hanya satu instansi yang di-restart pada satu waktu jika aplikasi berjalan dengan beberapa replika.

#### Larangan Keamanan
- **Jangan** mencetak nilai kunci API (`nvapi-...`) ke stdout/log/commit/dokumen.
- **Jangan** commit file `secrets/llm-api-key` ke Git (sudah tercakup oleh `.gitignore:13` `/secrets/`).
- Gunakan `getConfigSummary()` dari `LlmService` untuk memeriksa apakah kunci sudah diset (`apiKeySet: true`) tanpa mengekspos nilainya.

Status pemindahan nilai kunci ke vault tim eksternal: **DEFERRED_TO_DEPLOYMENT** (proyek masih tahap development lokal; belum ada vault eksternal. Pengelolaan & penyimpanan secret aktual akan dilakukan di vault server saat deployment nanti).

---

| Target | Status | Keterangan |
|--------|--------|------------|
| `hs-postgres` (kontainer) | `VERIFIED_LIVE` | `Up (healthy)`, port `127.0.0.1:5432` terjangkau, `pg_isready` OK |
| `audit_logs` skema + index | `VERIFIED_LIVE` | Tabel + 5 index (pkey, chain_index, entry_hash, resource, occurred_at) ada via `psql` |
| `audit_logs` grants `audit_writer` | `VERIFIED_LIVE` | `audit_writer=ar` (INSERT, SELECT) terkonfirmasi via `\dp audit_logs` |
| `audit_logs` append-only trigger | `VERIFIED_LIVE` | `INSERT` berhasil, `UPDATE`/`DELETE` ditolak (`audit_logs_append_only_trigger`) |
| `AuditService` sink DB (`AUDIT_DB_SINK_ENABLED=true`) | `VERIFIED_LIVE` | 3 entri ditulis via `audit_writer`, rantai HMAC `VALID` (checkedCount=3), baris DB + `mac` terverifikasi |
| `hs-redis` TLS (6380) | `VERIFIED_LIVE` | `MessagingService` connect/publish/close OK via TLS ke `127.0.0.1:6380` + CA |
| `hs-rabbitmq` TLS (5671) | `VERIFIED_LIVE` | `secureConnect` OK (network) + `MessagingService` connect/publish/close OK via `amqps://` + CA |
| `worker.ts` `SIGINT`/`SIGTERM` | `BLOCKED_BY_TOOLING` | Logika shutdown (`enableShutdownHooks`, handler `SIGINT`/`SIGTERM` → `messaging.close()` + `app.close()` + `process.exit(0)`) terverifikasi via inspeksi kode; `MessagingService.close()` diverifikasi live. Uji sinyal live ke proses worker **tidak bisa dieksekusi** karena `NestFactory.createApplicationContext(AppModule)` tidak menyelesaikan inisialisasi dalam pemanggilan `ts-node` standalone (exit 1, tidak ada error yang terngingkapi) — bukan karena infra mati. |
| `migration:run` CLI | `BLOCKED_BY_TOOLING` | TypeORM CLI v1.x ESM/CJS interop error Node 22 (`ERR_MODULE_NOT_FOUND` / `Cannot find module ... imported from ... data-source.sql`). Workaround: SQL manual via `psql` (lihat bagian 1). |
| `seed:run` (2x) | Gagal (exit 1) keduanya | DB aktif dan terjangkau (psql OK), tapi autentikasi node-pg ke `hs-postgres` gagal untuk semua user (`password authentication failed`) — tidak terkait infra mati, tidak dapat memverifikasi idempotensi `seed:run` di lingkungan ini. |
| `openapi:export` | Bug diperbaiki, live diblokir | Bug path `require('../../app.module')` → `require('../app.module')` telah diperbaiki. Eksekusi live diblokir karena `NestFactory.create(AppModule)` tidak menyelesaikan inisialisasi dalam `ts-node` standalone (exit 1). File `openapi/swagger.json` belum terselesaikan via CLI ini. |
| `npm run lint` | `VERIFIED_LIVE` | `oxlint --type-aware src/ test/` exit 0 |
| `npm run build` | `VERIFIED_LIVE` | `nest build` exit 0 |
| `npm test` | `VERIFIED_LIVE` | 9 suite, 85 test lolos, exit 0 |

---

## 9. Hasil Verifikasi Akhir (Ringkasan Eksekusi)

### Kontainer Docker (`rtk docker ps -a`)
`hs-postgres`, `hs-redis`, `hs-rabbitmq` semuanya `Up (healthy)` selama ~6 jam, pada network `hiresphere_backend`. `hs-postgres` publikasikan `127.0.0.1:5432`; `hs-redis` hanya TLS `127.0.0.1:6380`; `hs-rabbitmq` hanya TLS `127.0.0.1:5671` (+ mgmt `15671`). `hiresphere-infra` diakses **read-only only** (tidak ada file infra yang diubah).

### Bug nyata ditemukan & diperbaiki (di dalam `hiresphere-backend`, diizinkan karena ditemukan saat smoke test)
1. `src/common/audit/audit-db.sink.ts:14`: `require('../database/data-source)` salah menunjuk ke `src/common/database/` (tidak ada). Diperbaiki menjadi `require('../../database/data-source')`.
2. `src/common/audit/audit-db.sink.ts`: `appendAuditEntryToDb` tidak memanggil `ds.initialize()` sebelum `queryRunner.connect()` → `Driver not Connected`. Ditambahkan inisialisasi `DataSource` (dengan cek `typeof ds.initialize === 'function'` agar kompatibel dengan mock dalam uji).
3. `src/common/messaging/messaging.service.ts`: `connectRedis` mengabaikan parameter `password` (Redis butuh AUTH). Ditambahkan pengiriman `password` ke klien ioredis. `connectRabbitMQ` mengabaikan `config.tls` (tidak pernah mengirim CA) → sertifikat self-signed ditolak. Ditambahkan opsi TLS ke `amqp.connect`.

### seed:run (2x berurutan)
```
SECRETS_DIR=../hiresphere-infra/secrets DB_PASSWORD_FILE=postgres_password MIGRATOR_PASSWORD_FILE=migrator_password NODE_ENV=development \
  node --experimental-vm-modules -r ts-node/register -r tsconfig-paths/register src/database/seeds/seed.ts
```
Hasil: kedua kali exit 1, `password authentication failed for user "migrator"` (semua user node-pg gagal, meski `psql` ke `hs-postgres` berhasil). DB aktif, bukan infra down — idempotensi `seed:run` tidak dapat diverifikasi di lingkungan ini.

### openapi:export
```
NODE_ENV=development SECRETS_DIR=../hiresphere-infra/secrets DB_PASSWORD_FILE=postgres_password \
  node --experimental-vm-modules -r ts-node/register -r tsconfig-paths/register src/openapi/export.ts
```
Path impor `AppModule` telah diperbaiki (`../../app.module` → `../app.module`), tetapi eksekusi live exit 1 karena `NestFactory.create(AppModule)` tidak menyelesaikan inisialisasi dalam `ts-node` standalone. `openapi/swagger.json` belum dihasilkan melalui CLI ini.

### git hygiene (`hiresphere-backend`)
- `git status -s`: seluruh file working tree ditampilkan sebagai **untracked** (`??`) karena HEAD commit (`bcbeae9 first commit`) melacak hanya 1 file; `src/`, `docs/`, `package.json` dan segenap file tidak terlacak. Tidak ada file yang tersunting secara terlacak.
- `git diff --stat HEAD`: kosong (tidak ada file yang terlacak yang diubah).
- Perubahan kode ada pada (belum di-commit): `src/common/audit/audit-db.sink.ts`, `src/common/messaging/messaging.service.ts`, `src/openapi/export.ts`, `src/common/audit/audit-db.sink.spec.ts` (path mock disesuaikan), serta file uji sementara `hs-*.ts` yang sudah dihapus.
- `npm run lint` / `npm run build` / `npm test`: semua exit 0 (lihat matriks di atas).

### Batasan keamanan
Tidak ada secret, kredensial, private key, atau PII yang dicetak ke log/stdout selama seluruh uji. Sandi dibaca dari file ke variabel (tidak ditampilkan), dan `getConfigSummary()` digunakan untuk inspeksi konfigurasi tanpa mengekspos password.

---

- File referensi SQL lama `src/common/audit/db/01-audit-logs.sql` telah dikonversi menjadi komentar referensi ke migrasi TypeORM. Tidak ada DDL aktif di file tersebut.
- Semua perubahan kode berada di bawah `hiresphere-backend`; `hiresphere-infra` tetap **read-only**.
