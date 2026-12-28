# Dokumen Pintu Masuk Fase 1 — hiresphere-backend

Dokumen ini merupakan rencana pintu masuk (entry point) untuk Fase 1 pengembangan `hiresphere-backend`. Semua konten di bawah ini bersifat **dokumentasi dan perencanaan saja**; tidak ada implementasi kode fitur Fase 1 yang dimasukkan.

## Tabel Isi

1. [Konfirmasi Eksternal: Vault `migrator` & Jadwal Rotasi `nvapi-...`](#1-konfirmasi-eksternal)
2. [Kesiapan CI/CD Artefak OpenAPI (`openapi/swagger.json`)](#2-kesiapan-cicd-openapi)
3. [Definisi Scope Fitur Pertama Fase 1](#3-definisi-scope-fitur-fase-1)
4. [Prompt Awal Eksekusi Fase 1 (OpenCode CLI)](#4-prompt-awal-eksekusi-fase-1)
5. [Guardrail & Verifikasi](#5-guardrail-dan-verifikasi)

---

## 1. Konfirmasi Eksternal: Vault `migrator` & Jadwal Rotasi `nvapi-...`

### Status saat ini (dari `docs/runbooks/db-and-messaging-verification.md`)

**Section 8.1 — Catatan Operasional: `pg_hba.conf` & Kredensial `migrator`**

Checklist Vault Handoff (5 item, semua belum dicentang / belum diverifikasi dari repo):

| # | Item Checklist | Status |
|---|----------------|--------|
| 1 | Simpan nilai aktual `migrator` password di vault tim (luar Git) | `PENDING_EXTERNAL_VAULT_HANDOFF` |
| 2 | Pastikan file secret di `SECRETS_DIR` tidak memiliki trailing `\r` | `PENDING_EXTERNAL_VAULT_HANDOFF` |
| 3 | Pastikan `MIGRATOR_PASSWORD_FILE` di `.env` menunjuk ke nama file yang benar di `SECRETS_DIR` | `PENDING_EXTERNAL_VAULT_HANDOFF` |
| 4 | Jika password `migrator` dirotasi, jalankan `ALTER ROLE migrator WITH PASSWORD '<baru>'` di `hs-postgres` | `PENDING_EXTERNAL_VAULT_HANDOFF` |
| 5 | Verifikasi dengan `seed:run` (2x berurutan) untuk idempotency dan autentikasi node-pg | `PENDING_EXTERNAL_VAULT_HANDOFF` |

**Kesimpulan:** Tidak ada konfirmasi eksplisit dari pengguna maupun vault tim yang dapat diverifikasi dari repo. Status akhir: **`PENDING_EXTERNAL_VAULT_HANDOFF`**.

---

**Section 8.3 — Kebijakan Rotasi Kunci API NVIDIA NIM (`nvapi-...`)**

- Frekuensi rotasi: tiap 90 hari atau segera jika indikasi kompromi/kunci bocor.
- Rotasi juga saat anggota tim yang memiliki akses kunci keluar dari proyek.
- Langkah rotasi dilakukan di luar Git (generate kunci baru di portal NVIDIA NIM → ganti file `secrets/llm-api-key` → restart aplikasi → verifikasi smoke check → cabut kunci lama).
- Larangan: tidak mencetak kunci ke log, tidak commit `secrets/llm-api-key`, gunakan `getConfigSummary()` untuk pengecekan `apiKeySet`.

**Status pemindahan nilai kunci ke vault tim eksternal:** **`PENDING_EXTERNAL_VAULT_HANDOFF`** (belum dapat diverifikasi dari repo).

---

### Template Verifikasi Eksternal (tanpa nilai aktual)

Berikut adalah template verifikasi yang harus diisi oleh pengguna/vault tim sebelum Fase 1 dapat dianggap siap terkait kredensial:

| Verifikasi | Bukti yang Diperlukan | Status |
|------------|----------------------|--------|
| `migrator` password tersimpan di vault tim | Referensi lokasi vault (nama path, bukan nilai) | `PENDING_EXTERNAL_VAULT_HANDOFF` |
| File `secrets/migrator_password` bebas trailing `\r` | Hasil pemeriksaan file (tidak isi) | `PENDING_EXTERNAL_VAULT_HANDOFF` |
| `MIGRATOR_PASSWORD_FILE` di `.env` benar | Nilai variabel env (nama file saja) | `PENDING_EXTERNAL_VAULT_HANDOFF` |
| `seed:run` 2x berurutan exit 0 | Output log (tidak mencetak password) | `PENDING_EXTERNAL_VAULT_HANDOFF` |
| `nvapi-...` kunci tersimpan di vault tim | Referensi lokasi vault | `PENDING_EXTERNAL_VAULT_HANDOFF` |
| Smoke check NVIDIA NIM berhasil | Status HTTP/hasil (tanpa kunci) | `PENDING_EXTERNAL_VAULT_HANDOFF` |

Jika pengguna belum memberikan konfirmasi eksplisit, semua item di atas tetap bertahan sebagai **`PENDING_EXTERNAL_VAULT_HANDOFF`** dan tidak boleh ditandai `VERIFIED_LIVE` atau `BLOCKED_BY_USER_INPUT` tanpa bukti dari pengguna.

---

## 2. Kesiapan CI/CD Artefak OpenAPI (`openapi/swagger.json`)

### Audit Skrip & Konfigurasi yang Ada

| Item | Lokasi | Status |
|------|--------|--------|
| Skrip ekspor OpenAPI | `package.json:29` — `openapi:export` | `VERIFIED_REPO` |
| Git ignore artefak | `.gitignore:16` — `openapi/` | `VERIFIED_REPO` |
| Dokumentasi alur ekspor & validasi JSON | `docs/runbooks/db-and-messaging-verification.md` section 8.2 | `VERIFIED_REPO` |
| File CI/CD workflow (`.github/workflows/`, GitLab CI) | Tidak ada | `SKIPPED` (belum ada di repo) |

### Kesimpulan Kesiapan

- Skrip `npm run openapi:export` sudah berfungsi (verified exit 0 dalam Fase 0).
- `.gitignore` sudah mencegah `openapi/` di-commit.
- Dokumentasi validasi JSON minimal sudah tersedia di runbook section 8.2.
- **Tidak ada pipeline CI/CD yang aktif** — rekomendasi CI/CD sudah didokumentasikan sebagai rencana masa depan, tidak diimplementasikan sebagai pipeline palsu.

### Draft Template Langkah CI/CD (untuk digunakan jika workflow ditambahkan)

Berikut adalah contoh blok langkah CI/CD yang dapat disalin ke file workflow (mis. `.github/workflows/release.yml`) saat pipeline rilis ditambahkan di masa depan. **Ini adalah draft saja, tidak diaktifkan di repo saat ini.**

```yaml
# Contoh: langkah CI/CD untuk artefak OpenAPI (draft, belum diimplementasikan)
- name: Install dependencies
  run: npm ci

- name: Build application
  run: npm run build

- name: Export OpenAPI artifact
  run: npm run openapi:export
  env:
    SECRETS_DIR: ${{ secrets.SECRETS_DIR }}
    DB_PASSWORD_FILE: ${{ secrets.DB_PASSWORD_FILE }}
    MIGRATOR_PASSWORD_FILE: ${{ secrets.MIGRATOR_PASSWORD_FILE }}
    LLM_API_KEY_FILE: ${{ secrets.LLM_API_KEY_FILE }}
    CRYPTO_ACTIVE_KEY_ID: ${{ secrets.CRYPTO_ACTIVE_KEY_ID }}
    CRYPTO_KEY_DEV: ${{ secrets.CRYPTO_KEY_DEV }}

- name: Validate OpenAPI JSON
  run: |
    node -e "JSON.parse(require('fs').readFileSync('openapi/swagger.json','utf8')); echo 'openapi/swagger.json: valid JSON'"
    node -e "const d=JSON.parse(require('fs').readFileSync('openapi/swagger.json','utf8')); if(!d.openapi||!d.paths||!d.info)throw new Error('openapi/swagger.json: struktur tidak lengkap'); echo 'openapi/swagger.json: struktur lengkap'"

- name: Upload OpenAPI artifact
  uses: actions/upload-artifact@v4
  with:
    name: openapi-swagger
    path: openapi/swagger.json
```

**Catatan:** Semua environment variabel di atas harus disediakan melalui CI secrets (GitHub Secrets / GitLab CI variables), **tidak** dicetak ke log, dan **tidak** di-commit ke repo.

---

## 3. Definisi Scope Fitur Pertama Fase 1

### Inventarisasi Modul Existing di `src/`

Berikut adalah daftar modul yang sudah ada dan relevan untuk Fase 1:

| Modul | Path | Tanggung Jawab |
|-------|------|----------------|
| `LlmModule` / `LlmService` | `src/common/llm/` | Klien LLM kompatibel OpenAI REST ke NVIDIA NIM (`chatCompletion`, `streamChatCompletion`, `getConfigSummary`) |
| `AuditModule` / `AuditService` | `src/common/audit/` | Audit trail dengan rantai HMAC, sanitasi metadata, persistence opsional via `appendAuditEntryToDb` |
| `AuditDbSink` | `src/common/audit/audit-db.sink.ts` | Persistensi entri audit ke tabel `audit_logs` via role `audit_writer` |
| `MessagingModule` / `MessagingService` | `src/common/messaging/` | Koneksi & publish ke Redis/RabbitMQ dengan TLS |
| `SecretsModule` / `SecretsService` | `src/common/secrets/` | Pembacaan secret dari file (`*_FILE`) dengan env fallback |
| `CryptoModule` / `CryptoService` | `src/common/crypto/` | Enkripsi/dekripsi simetris, blind index, redaction |
| `AppModule` | `src/app.module.ts` | Root module yang mengimpor semua common module di atas |
| `data-source.ts` | `src/database/data-source.ts` | TypeORM DataSource per role (`app_rw`, `migrator`, `audit_writer`) |
| `seed.ts` | `src/database/seeds/seed.ts` | Dry-run verifikasi koneksi + tabel `audit_logs` |

**Tidak ada** modul rekrutmen/asesmen yang sudah ada di `src/`. Modul tersebut harus dibuat dari nol dalam Fase 1.

---

### Scope Fitur Pertama Fase 1

**Judul:** Integrasi Modul Rekrutmen/ASESmen dengan `LlmService` + `AuditService` (Append-Only Sink)

**Deskripsi singkat:**
Membuat modul baru di `src/` yang menyediakan endpoint/fungsi untuk ai-assisted recruitment/assessment, menggunakan `LlmService` untuk generate konten melalui NVIDIA NIM, dan mencatat setiap interaksi ke `AuditService` dengan persistensi append-only ke tabel `audit_logs`.

#### In Scope (didalam cakupan Fase 1)

1. **Modul baru:** `src/common/recruitment/` (atau nama yang sesuai) yang mengimpor `LlmModule`, `AuditModule`, dan `SecretsModule` dari `AppModule`.
2. **Fungsi LLM:** Panggilan `chatCompletion` ke `LlmService` dengan model `nvidia/nemotron-3.5-super-vl-120b-a12b` melalui `LLM_BASE_URL`/`LLM_API_KEY_FILE`.
3. **Audit sink:** Setiap panggilan LLM dicatat sebagai entri `AuditEventInput` dengan `actorType: 'system'` atau `'user'`, `action` sesuai konteks (mis. `ai_screening`, `ai_assessment`), dan `outcome: 'success'/'failure'/'denied'`.
4. **Persistensi audit:** `AuditService` menggunakan `appendAuditEntryToDb` sebagai persistence, menulis ke `audit_logs` via role `audit_writer`.
5. **Sanitasi metadata:** `AuditService.sanitizeMetadata` otomatis meredaksi field sensitif (`password`, `token`, `secret`, `authorization`, `nik`, dll.) sebelum disimpan.
6. **Verifikasi rantai HMAC:** `AuditService.verifyChain()` memvalidasi integritas entri audit setelah ditulis.
7. **Error handling:** Jika `LlmService` gagal (mis. 401 dari NVIDIA NIM), audit entri dengan `outcome: 'failure'` tetap ditulis, dan error dilemparkan tanpa mencetak kunci API.

#### Non-Goals (di luar cakupan Fase 1)

- Tidak ada implementasi endpoint HTTP/REST baru di `AppController` (kecuali sebagaimana ditentukan dalam prompt Fase 1).
- Tidak ada migrasi database baru (tabel `audit_logs` sudah ada dari Fase 0).
- Tidak ada integrasi MessagingService (Redis/RabbitMQ) dalam fitur pertama.
- Tidak ada perubahan pada `LlmService`, `CryptoService`, `AuditService`, atau `MessagingService` logika inti.
- Tidak ada penambahan dependensi baru (`package.json` / `package-lock.json` tidak diubah).
- Tidak ada integrasi dengan sistem rekrutmen eksternal (ATS, dll.).

#### Kontrak Data (Input / Output)

**Input (ke fungsi Fase 1):**
```ts
interface RecruitmentAiInput {
  candidateId: string;
  assessmentType: 'screening' | 'technical' | 'behavioral';
  jobId: string;
  prompt: string;
  actorType: 'user' | 'system';
  actorId?: string | null;
}
```

**Output (dari fungsi Fase 1):**
```ts
interface RecruitmentAiOutput {
  entryHash: string;
  chainIndex: number;
  llmResponse: string;
  auditEntry: AuditEntry;
  outcome: 'success' | 'failure' | 'denied';
}
```

#### Failure / Fallback Handling

| Kondisi | Tindakan |
|---------|----------|
| `LLM_API_KEY_FILE` kosong / tidak tersedia | `LlmService` melempar error saat konstruktor; Fase 1 menangkap dan mencatat audit `outcome: 'denied'` |
| NVIDIA NIM mengembalikan 401 / error jaringan | `chatCompletion` melempar error; Fase 1 menangkap, mencatat audit `outcome: 'failure'`, dan melemparkan error yang sudah di-sanitasi (tanpa kunci) |
| `AuditService.appendEvent` gagal (DB down) | Error dilemparkan; entri audit tetap ada di memori (`this.entries`) tetapi tidak di-persistensi |
| `verifyChain()` gagal | Error dilemparkan dengan `firstBrokenIndex` dan `reason` |

#### Acceptance Criteria

- [ ] Modul baru dapat diimpor ke `AppModule` tanpa error build.
- [ ] Panggilan `chatCompletion` ke `LlmService` berhasil (asumsi `secrets/llm-api-key` berisi kunci valid).
- [ ] Setiap panggilan LLM menghasilkan entri audit di `AuditService.entries` dengan `chainIndex` berurutan.
- [ ] `AuditService.verifyChain()` mengembalikan `valid: true` setelah semua entri ditulis.
- [ ] Field sensitif dalam `metadata` di-redaksi (tidak ada `password`, `token`, `nik`, dll. dalam entri yang tersimpan).
- [ ] Error dari NVIDIA NIM tidak mencetak nilai kunci API ke log/stdout.
- [ ] `npm run lint`, `npm run build`, dan `npm test` semua exit 0 setelah implementasi Fase 1.

---

## 4. Prompt Awal Eksekusi Fase 1 (OpenCode CLI)

Berikut adalah draft prompt siap pakai yang dapat diberikan kepada OpenCode CLI untuk menjalankan implementasi Fase 1. Prompt ini mencakup guardrail ketat dan verifikasi akhir.

```
Anda akan mengimplementasikan Fitur Pertama Fase 1 di repository hiresphere-backend.

## Konteks
Repo ini berada di tahap Fase 0 (selesai). Tag fase-0 (b213ca4) tidak boleh digeser atau dimodifikasi. Head saat ini adalah b4abc5e / ea95a20 (commit pra-Fase 1 dokumentasi).

## Tujuan
Implementasi integrasi modul baru di src/ yang menggunakan LlmService (NVIDIA NIM) dan mencatat setiap interaksi ke AuditService dengan persistensi append-only ke tabel audit_logs.

## Guardrail Ketat (DILARANG melanggar)
1. Repository hiresphere-infra: READ-ONLY ONLY. Dilarang mengedit file di dalam hiresphere-infra.
2. Dilarang mengakses, mencetak, menulis, atau menyalin API key (nvapi-...), kredensial DB/migrator, secret, private key, atau PII ke stdout/log/dokumen/commit.
3. Dilarang menggeser atau memodifikasi tag fase-0 (b213ca4) maupun riwayat commit sebelumnya.
4. Dilarang mengimplementasikan kode di luar scope fitur pertama Fase 1.
5. Dilarang mengubah logika bisnis LlmService, CryptoService, AuditService, atau MessagingService.
6. Dilarang menambah dependensi baru (package.json / package-lock.json tidak boleh diubah).
7. Untuk konfirmasi vault/rotasi eksternal: tandai jujur sebagai PENDING_EXTERNAL_VAULT_HANDOFF / BLOCKED_BY_USER_INPUT. JANGAN mengklaim sudah terverifikasi di vault tim.

## Tugas yang Harus Diselesaikan

### A. Buat modul baru di src/common/recruitment/ (atau nama yang disetujui)
- Modul harus diimpor ke AppModule (src/app.module.ts) sebagai impor tambahan.
- Modul mengimpor LlmModule, AuditModule, dan SecretsModule dari AppModule (tidak duplikasi module yang sudah ada).

### B. Implementasikan fungsi inti
- Fungsi menerima input: candidateId, assessmentType, jobId, prompt, actorType, actorId (opsional).
- Fungsi memanggil LlmService.chatCompletion dengan model nvidia/nemotron-3.5-super-vl-120b-a12b.
- Fungsi mencatat setiap interaksi ke AuditService.appendEvent dengan actorType, action, resourceType, resourceId, outcome, dan metadata yang sudah disanitasi.
- Fungsi mengembalikan entryHash, chainIndex, llmResponse, auditEntry, dan outcome.

### C. Audit Sink (append-only)
- AuditService harus menggunakan appendAuditEntryToDb sebagai persistence.
- Setiap entri audit ditulis ke tabel audit_logs via role audit_writer.
- Verifikasi rantai HMAC (AuditService.verifyChain()) harus valid setelah semua entri ditulis.

### D. Error Handling
- Jika LlmService gagal (401, error jaringan, dll.), tangkap error, catat audit dengan outcome: 'failure', dan lemparkan error yang sudah di-sanitasi (tanpa kunci API).
- Jika AuditService persistence gagal, lemparkan error namun entri tetap ada di memori.

### E. Sanitasi Metadata
- Gunakan AuditService.sanitizeMetadata untuk meredaksi field sensitif (password, token, secret, authorization, nik, ssn, dll.) sebelum disimpan.

## Kriteria Penerimaan (Harus semua terpenuhi sebelum selesai)

- [ ] Modul baru dapat diimpor ke AppModule tanpa error build.
- [ ] Panggilan chatCompletion ke LlmService berhasil (asumsi secrets/llm-api-key berisi kunci valid).
- [ ] Setiap panggilan LLM menghasilkan entri audit di AuditService.entries dengan chainIndex berurutan.
- [ ] AuditService.verifyChain() mengembalikan valid: true setelah semua entri ditulis.
- [ ] Field sensitif dalam metadata di-redaksi (tidak ada password, token, nik, dll. dalam entri yang tersimpan).
- [ ] Error dari NVIDIA NIM tidak mencetak nilai kunci API ke log/stdout.
- [ ] npm run lint exit 0
- [ ] npm run build exit 0
- [ ] npm test exit 0 (semua test lolos, termasuk test LlmService yang sudah ada)

## Verifikasi Akhir
Setelah implementasi selesai, jalankan berurutan:
1. npm run lint
2. npm run build
3. npm test

Laporkan output dan exit code akhir untuk ketiga perintah di atas. Jika ada kegagalan, perbaiki sebelum melaporkan selesai.

## Output yang Diharapkan
- Kode sumber modul baru di src/common/recruitment/ (atau nama lain yang disetujui).
- Perubahan di src/app.module.ts untuk mengimpor modul baru.
- Test baru (jika diperlukan) di src/common/recruitment/*.spec.ts.
- Laporan hasil verifikasi (lint, build, test) dengan exit code.
- Tidak ada file hs-*.ts sementara yang tersisa di root repo.
- Tidak ada secret atau kunci API yang dicetak ke log/commit/dokumen.

Mulai implementasi sekarang.
```

---

## 5. Guardrail & Verifikasi

### Status Tag
- Tag `fase-0` (`b213ca4`): **tidak diubah, tidak digeser**.
- Commit terkait dokumen ini: `ea95a20` (pra-Fase 1 dokumentasi), tidak melacak fitur Fase 1.

### Status Eksternal
- Vault `migrator` & rotasi `nvapi-...`: **`PENDING_EXTERNAL_VAULT_HANDOFF`** (belum ada konfirmasi eksplisit dari pengguna).

### Verifikasi (jika ada file tracked yang diubah)
- `npm run lint` → exit 0
- `npm run build` → exit 0
- `npm test` → exit 0 (70/70 tests, 8 suites)

---

## Catatan Akhir

Dokumen ini adalah **rencana pintu masuk Fase 1**, bukan implementasi fitur. Implementasi kode Fase 1 harus dilakukan dalam sesi terpisah menggunakan prompt di section 4, dengan mematuhi semua guardrail yang tercantum.