# Dokumen Pintu Masuk Fase 2 — hiresphere-backend

Dokumen ini merupakan rencana pintu masuk (entry point) untuk Fase 2 pengembangan `hiresphere-backend`. Semua konten di bawah ini bersifat **dokumentasi dan perencanaan saja**; tidak ada implementasi kode fitur Fase 2 yang dimasukkan.

## Tabel Isi

1. [Audit Read-Only Baseline Fase 1](#1-audit-read-only-baseline-fase-1)
2. [Definisi Scope & Prompt Eksekusi Fase 2](#2-definisi-scope-dan-prompt-eksekusi-fase-2)
3. [Kontrak / DTO Pemanggil Internal](#3-kontrak-dto-pemanggil-internal)
4. [Kebijakan Retry & Timeout](#4-kebijakan-retry--timeout)
5. [Eksposur Terkontrol & Non-Goals](#5-eksposur-terkontrol--non-goals)
6. [Prompt Eksekusi Fase 2 (OpenCode CLI)](#6-prompt-eksekusi-fase-2-opencode-cli)
7. [Guardrail & Verifikasi](#7-guardrail-dan-verifikasi)

---

## 1. Audit Read-Only Baseline Fase 1

### Inventarisasi Modul `src/common/recruitment/`

| File | Tujuan | Status |
|------|--------|--------|
| `recruitment.types.ts` | `RecruitmentAiInput` dan `RecruitmentAiOutput` interfaces | `VERIFIED_REPO` |
| `recruitment.service.ts` | `RecruitmentService` dengan `runAssessment(input)` memanggil `LlmService.chatCompletion` dan `AuditService.appendEvent` | `VERIFIED_REPO` |
| `recruitment.module.ts` | `@Global() @Module` mengimpor `LlmModule`, `AuditModule`, `SecretsModule`; menyediakan `RecruitmentService` | `VERIFIED_REPO` |
| `recruitment.service.spec.ts` | 4 unit test terisolasi (mocked `LlmService`, `AuditService` tanpa jaringan live) | `VERIFIED_REPO` |

### Wiring ke `src/app.module.ts`

`RecruitmentModule` diimpor ke `AppModule` sebagai `imports` tambahan. Status: `VERIFIED_REPO`.

### Gap Analisis (Fase 1 → Fase 2)

| Area | Kondisi Fase 1 | Kebutuhan Fase 2 | Status |
|------|---------------|------------------|--------|
| **DTO / Kontrak input** | `RecruitmentAiInput` adalah interface plain TypeScript tanpa validasi tipe/panjang/kewajiban field | DTO terstruktur dengan validasi tipe data, panjang maksimal, field wajib, dan sanitasi metadata sebelum dikirim ke `LlmService` dan `AuditService` | **Gap** |
| **Kebijakan retry & timeout** | Tidak ada; `chatCompletion` dipanggil sekali langsung, tidak ada retry pada transient error, tidak ada timeout eksplisit | Kebijakan retry (maksimal 3x, exponential backoff) hanya untuk transient error (jaringan, 429, 5xx), timeout per panggilan dan total operasi, error auth/validasi tidak di-retry | **Gap** |
| **Eksposur terkontrol** | `RecruitmentModule` adalah `@Global()`, tidak ada lapisan pemanggil terkontrol di antara `RecruitmentService` dan caller | Desain batas eksposur (internal-only atau controlled HTTP endpoint), mekanisme kontrol akses/guard, non-goals yang tegas | **Gap** |
| **Idempotency / audit behavior pada retry** | Tidak ada mekanisme idempotency key; setiap panggilan menghasilkan entri audit baru | Idempotency key opsional untuk mencegah duplikasi entri audit saat retry; perilaku audit saat timeout/retry | **Gap** |
| **Error handling** | Error disanitasi (API key di-ganti dengan `[REDACTED]`), dilemparkan ke caller | Error codes terstruktur (`LLM_API_ERROR`, `AUDIT_PERSISTENCE_ERROR`, `VALIDATION_ERROR`, `RETRY_EXHAUSTED`) tanpa bocorkan secret/payload sensitif | **Gap** |

---

## 2. Definisi Scope & Prompt Eksekusi Fase 2

### Judul Fitur

**Integrasi Rekrutmen/ASESmen dengan Retry Policy, DTO Terkontrol, dan Eksposur Terbatas**

### Deskripsi Singkat

Fase 2 menambahkan lapisan kontrol atas `RecruitmentService` yang sudah ada dari Fase 1:
1. **DTO terkontrol** untuk pemanggil internal (input/output terstruktur dengan validasi).
2. **Kebijakan retry & timeout** untuk panggilan `LlmService.chatCompletion` (hanya transient error, exponential backoff, timeout per panggilan dan total).
3. **Eksposur terkontrol** (opsional) untuk membatasi akses ke `RecruitmentService` tanpa membuka endpoint HTTP yang tidak perlu.

### Lokasi Implementasi (Target)

Semua kode baru berada di `src/common/recruitment/` (tidak ada modul baru di luar direktori ini). Tidak ada perubahan pada `LlmService`, `CryptoService`, `AuditService`, `SecretsService`, atau `MessagingService`.

---

## 3. Kontrak / DTO Pemanggil Internal

### Input DTO (Pemanggil Internal)

```ts
interface RecruitmentAssessmentRequest {
  candidateId: string;              // required, non-empty, max 64 chars
  assessmentType: 'screening' | 'technical' | 'behavioral'; // required
  jobId: string;                    // required, non-empty, max 64 chars
  prompt: string;                   // required, non-empty, max 4000 chars
  actorType: 'user' | 'system';     // required
  actorId?: string | null;          // optional, max 64 chars if present
  modelOverride?: string;           // optional, must match allowed model list if present
  temperature?: number;             // optional, 0.0 to 2.0 if present
  top_p?: number;                   // optional, 0.0 to 1.0 if present
  max_tokens?: number;              // optional, 1 to 16384 if present
  idempotencyKey?: string | null;   // optional, UUID format if present, prevents duplicate audit entries
}
```

### Output DTO (Pemanggil Internal)

```ts
interface RecruitmentAssessmentResponse {
  entryHash: string;
  chainIndex: number;
  llmResponse: string;
  auditEntryId: string;      // entryHash sebagai referensi audit
  outcome: 'success' | 'failure' | 'denied';
  processingTimeMs: number;  // waktu eksekusi total
  retriesUsed: number;       // jumlah retry yang dilakukan (0 jika tidak ada retry)
}
```

### Error DTO

```ts
interface RecruitmentAssessmentError {
  code: 'VALIDATION_ERROR' | 'LLM_API_ERROR' | 'AUDIT_PERSISTENCE_ERROR' |
        'AUDIT_CHAIN_VERIFICATION_ERROR' | 'RETRY_EXHAUSTED' | 'TIMEOUT_ERROR';
  message: string;           // sudah di-sanitasi (tidak ada API key / secret)
  retryable: boolean;        // true jika caller boleh mencoba ulang
  originalErrorType?: string;// jenis error asli tanpa nilai sensitif (mis. 'network_timeout', 'auth_failure')
}
```

### Aturan Validasi Input

| Aturan | Detail |
|--------|--------|
| `candidateId` | Harus diisi, string non-kosong, maksimal 64 karakter |
| `assessmentType` | Harus salah satu dari `'screening'`, `'technical'`, `'behavioral'` |
| `jobId` | Harus diisi, string non-kosong, maksimal 64 karakter |
| `prompt` | Harus diisi, string non-kosong, maksimal 4000 karakter |
| `actorType` | Harus salah satu dari `'user'`, `'system'` |
| `actorId` | Opsional, jika diisi string non-kosong maksimal 64 karakter |
| `modelOverride` | Opsional, jika diisi harus cocok dengan daftar model yang diizinkan |
| `temperature` | Opsional, jika diisi harus dalam rentang 0.0 s.d. 2.0 |
| `top_p` | Opsional, jika diisi harus dalam rentang 0.0 s.d. 1.0 |
| `max_tokens` | Opsional, jika diisi harus dalam rentang 1 s.d. 16384 |
| `idempotencyKey` | Opsional, jika diisi harus format UUID |

### Sanitasi Metadata Sebelum Disimpan ke Audit

Sebelum metadata disimpan ke `AuditService.appendEvent()`, semua field sensitif harus di-redaksi:
- Field dengan kata kunci: `password`, `token`, `secret`, `authorization`, `apikey`, `api_key`, `cookie`, `ssn`, `nik`, `access_token`, `refresh_token`, `private_key`
- Nilai yang terdeteksi sebagai email atau nomor telepon harus di-redaksi
- Nilai yang tersisa tetap disimpan untuk keperluan audit trail

---

## 4. Kebijakan Retry & Timeout

### Tabel Parameter

| Parameter | Nilai Default | Keterangan |
|-----------|--------------|------------|
| `llmRequestTimeoutMs` | 30000 | Timeout maksimal untuk satu panggilan `chatCompletion` |
| `totalOperationTimeoutMs` | 120000 | Timeout maksimal untuk seluruh `runAssessment` (termasuk retry dan audit persistence) |
| `maxRetries` | 3 | Maksimal percobaan ulang setelah gagal pertama |
| `initialDelayMs` | 1000 | Delay awal sebelum retry pertama |
| `maxDelayMs` | 10000 | Delay maksimal antara percobaan retry |
| `backoffMultiplier` | 2 | Faktor perkalian delay (exponential backoff) |
| `retryableErrorCodes` | `ETIMEDOUT`, `ECONNREFUSED`, `429`, `502`, `503`, `504` | Error yang boleh di-retry |
| `nonRetryableErrorCodes` | `400`, `401`, `403`, `404`, `409`, `validation_error`, `auth_failure` | Error yang TIDAK boleh di-retry |

### Logika Retry

```
1. Panggilan ke LlmService.chatCompletion dengan timeout llmRequestTimeoutMs
2. Jika berhasil → lanjut ke AuditService.appendEvent
3. Jika gagal dengan error retryable → tunggu delay (exponential backoff), ulangi (max maxRetries)
4. Jika gagal dengan error non-retryable → lempar RecruitmentAssessmentError segera dengan code yang sesuai
5. Jika retry habis → lempar RecruitmentAssessmentError dengan code 'RETRY_EXHAUSTED'
6. Jika AuditService.appendEvent gagal → lempar error dengan code 'AUDIT_PERSISTENCE_ERROR' (TIDAK di-retry)
7. Jika verifyChain() gagal → lempar error dengan code 'AUDIT_CHAIN_VERIFICATION_ERROR' (TIDAK di-retry)
8. Jika total waktu melebihi totalOperationTimeoutMs → lempar error dengan code 'TIMEOUT_ERROR'
```

### Perilaku Idempotency & Audit Saat Retry

- Jika `idempotencyKey` disediakan, `RecruitmentService` harus memeriksa apakah entri audit dengan `idempotencyKey` yang sama sudah ada sebelum menulis entri baru (mencegah duplikasi entri saat retry).
- Setiap percobaan LLM yang berhasil menghasilkan entri audit baru dengan `chainIndex` berurutan.
- Jika retry terjadi setelah LLM berhasil tapi sebelum audit tersimpan, entri audit hanya ditulis sekali untuk hasil LLM yang berhasil terakhir.
- `verifyChain()` dipanggil setelah `appendEvent` berhasil; jika gagal, error dilemparkan tanpa mencoba ulang append.

---

## 5. Eksposur Terkontrol & Non-Goals

### Desain Eksposur

`RecruitmentService` tetap berada di `src/common/recruitment/` dan diimpor ke `AppModule` sebagai `@Global() @Module`. Eksposur terbatas pada:

1. **Internal Service Layer** (direkomendasikan): `RecruitmentService` dapat dipanggil oleh service internal lain melalui DI (Dependency Injection) NestJS tanpa endpoint HTTP.
2. **Controller Terbatas (opsional, masa depan)**: Jika ada kebutuhan endpoint HTTP, tambahkan controller di `src/common/recruitment/` dengan:
   - Rate limiting (menggunakan `@nestjs/throttler` yang sudah ada di dependensi)
   - Validasi input menggunakan Zod (sudah ada di dependensi)
   - Autentikasi/otorisasi menggunakan role yang sudah ada
   - Tidak mencetak API key atau payload sensitif ke log

### Non-Goals (Di Luar Cakupan Fase 2)

- Tidak ada endpoint HTTP/REST baru di `AppController`
- Tidak ada migrasi database atau perubahan skema `audit_logs`
- Tidak ada integrasi `MessagingService` (Redis/RabbitMQ)
- Tidak ada perubahan pada `LlmService`, `CryptoService`, `AuditService`, `SecretsService`, atau `MessagingService`
- Tidak ada penambahan dependensi baru (`package.json` / `package-lock.json` tidak diubah)
- Tidak ada integrasi dengan sistem rekrutmen eksternal (ATS, dll.)
- Tidak ada implementasi penuh controller HTTP di Fase 2 (hanya dokumentasi struktur dan siap siapkan)

---

## 6. Prompt Eksekusi Fase 2 (OpenCode CLI)

Berikut adalah prompt siap pakai yang dapat diberikan kepada OpenCode CLI untuk menjalankan implementasi Fase 2. Prompt ini mencakup guardrail ketat dan verifikasi akhir.

```
Anda akan mengimplementasikan Fitur Fase 2 di repository hiresphere-backend.

## Konteks
Repo ini berada di tahap Fase 1 (selesai). Tag fase-0 (b213ca4) tidak boleh digeser atau dimodifikasi. Head saat ini adalah commit terbaru dari implementasi Fase 1.

## Tujuan
Implementasi integrasi modul baru di src/common/recruitment/ yang menggunakan LlmService (NVIDIA NIM) dan mencatat setiap interaksi ke AuditService dengan persistensi append-only ke tabel audit_logs, dengan penambahan DTO terkontrol, kebijakan retry & timeout, dan eksposur terkontrol.

## Guardrail Ketat (DILARANG melanggar)
1. Repository hiresphere-infra: READ-ONLY ONLY. Dilarang mengedit file di dalam hiresphere-infra.
2. Dilarang mengakses, mencetak, menulis, atau menyalin API key (nvapi-...), kredensial DB/migrator, secret, private key, atau PII ke stdout/log/dokumen/commit.
3. Dilarang menggeser atau memodifikasi tag fase-0 (b213ca4) maupun riwayat commit sebelumnya.
4. Dilarang mengimplementasikan kode di luar scope Fase 2.
5. Dilarang mengubah logika bisnis LlmService, CryptoService, AuditService, SecretsService, atau MessagingService.
6. Dilarang menambah dependensi baru (package.json / package-lock.json tidak boleh diubah).
7. Dilarang mengubah skema audit_logs atau menambahkan migrasi database baru.
8. Untuk konfirmasi vault/rotasi eksternal: tandai jujur sebagai DEFERRED_TO_DEPLOYMENT. JANGAN mengklaim sudah terverifikasi di vault tim.

## Tugas yang Harus Diselesaikan

### A. Perbaiki DTO di recruitment.types.ts
- Tambahkan field modelOverride, temperature, top_p, max_tokens, idempotencyKey ke RecruitmentAiInput
- Tambahkan field processingTimeMs, retriesUsed ke RecruitmentAiOutput
- Buat RecruitmentAssessmentError interface
- Tambahkan tipe data untuk error codes

### B. Implementasikan Retry & Timeout Policy di RecruitmentService
- Tambahkan parameter opsi untuk retry dan timeout di runAssessment
- Implementasikan exponential backoff untuk transient error (429, 502, 503, 504, ETIMEDOUT, ECONNREFUSED)
- Jangan retry untuk error auth/validasi (400, 401, 403, 404)
- Batasi total waktu eksekusi dengan totalOperationTimeoutMs
- Terapkan idempotencyKey untuk mencegah duplikasi entri audit saat retry

### C. Sanitasi Metadata
- Pastikan field sensitif di-redaksi sebelum disimpan ke AuditService (password, token, secret, authorization, nik, ssn, dll.)

### D. Error Handling yang Aman
- Error dari LlmService harus di-sanitasi (ganti nvapi-... dengan [REDACTED])
- Error harus memiliki code yang terstruktur (LLM_API_ERROR, AUDIT_PERSISTENCE_ERROR, VALIDATION_ERROR, RETRY_EXHAUSTED, TIMEOUT_ERROR)
- Error harus memiliki field retryable (boolean)

### E. Unit Test Terisolasi
- Buat test untuk retry policy (tanpa jaringan live)
- Buat test untuk sanitasi error (tidak ada kunci API yang bocor)
- Buat test untuk DTO validasi
- Buat test untuk idempotencyKey mencegah duplikasi entri audit

## Kriteria Penerimaan (Harus semua terpenuhi sebelum selesai)

- [ ] RecruitmentService mendukung parameter tambahan (modelOverride, temperature, top_p, max_tokens)
- [ ] Kebijakan retry & timeout terimplementasi dan dapat dikonfigurasi
- [ ] Error dari LlmService di-sanitasi (tidak ada nvapi-... dalam pesan error)
- [ ] Error dari LlmService dapat di-retry jika error bersifat retryable
- [ ] AuditService.appendEvent tetap dipanggil setelah retry LLM berhasil
- [ ] AuditService.verifyChain() dipanggil setelah appendEvent berhasil
- [ ] Unit test terisolasi untuk retry policy (tanpa jaringan live)
- [ ] Unit test terisolasi untuk sanitasi error (tidak ada kunci API yang bocor)
- [ ] Unit test terisolasi untuk DTO validasi
- [ ] Unit test terisolasi untuk idempotencyKey mencegah duplikasi entri audit
- [ ] npm run lint exit 0
- [ ] npm run build exit 0
- [ ] npm test exit 0 (semua test lolos, termasuk test Fase 1 yang sudah ada)
- [ ] Tag fase-0 (b213ca4) tidak diubah atau digeser

## Verifikasi Akhir
Setelah implementasi selesai, jalankan berurutan:
1. npm run lint
2. npm run build
3. npm test

Laporkan output dan exit code akhir untuk ketiga perintah di atas. Jika ada kegagalan, perbaiki sebelum melaporkan selesai.

## Output yang Diharapkan
- Perubahan di src/common/recruitment/recruitment.types.ts (DTO tambahan)
- Perubahan di src/common/recruitment/recruitment.service.ts (retry/timeout, sanitasi, error handling)
- Test baru di src/common/recruitment/recruitment.service.spec.ts
- Laporan hasil verifikasi (lint, build, test) dengan exit code
- Tidak ada file hs-*.ts sementara yang tersisa di root repo
- Tidak ada secret atau kunci API yang dicetak ke log/commit/dokumen

Mulai implementasi sekarang.
```

---

## 7. Guardrail & Verifikasi

### Status Tag
- Tag `fase-0` (`b213ca4`): **tidak diubah, tidak digeser**.

### Status Eksternal
- Vault `migrator` & rotasi `nvapi-...`: **`DEFERRED_TO_DEPLOYMENT`** (proyek masih tahap development lokal; belum ada vault eksternal).

### Verifikasi (jika ada file tracked yang diubah)
- `npm run lint` → exit 0
- `npm run build` → exit 0
- `npm test` → exit 0 (semua test lolos, termasuk test Fase 1 yang sudah ada)

---

## Catatan Akhir

Dokumen ini adalah **rencana pintu masuk Fase 2**, bukan implementasi fitur. Implementasi kode Fase 2 harus dilakukan dalam sesi terpisah menggunakan prompt di section 6, dengan mematuhi semua guardrail yang tercantum.
