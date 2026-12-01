# WA Gateway Syafiq

> Gateway WhatsApp berbasis REST API menggunakan [Hono](https://hono.dev/) dan [Baileys](https://github.com/WhiskeySockets/Baileys) versi terbaru. Mendukung multi-session, QR code, dan pairing code.

---

## Daftar Isi

- [Deskripsi](#deskripsi)
- [Tech Stack](#tech-stack)
- [Struktur Proyek](#struktur-proyek)
- [Prasyarat](#prasyarat)
- [Instalasi & Menjalankan](#instalasi--menjalankan)
- [Environment Variables](#environment-variables)
- [Deploy ke Production](#deploy-ke-production)
- [Autentikasi](#autentikasi)
- [Dokumentasi API](#dokumentasi-api)
  - [Session](#session)
  - [Message](#message)
- [Manajemen Session](#manajemen-session)
- [Error Handling](#error-handling)
- [Catatan](#catatan)

---

## Deskripsi

WA Gateway Syafiq adalah REST API gateway untuk WhatsApp yang memungkinkan Anda mengirim dan menerima pesan WhatsApp secara terprogram. Proyek ini dibangun menggunakan [Hono](https://hono.dev/) dan library Baileys secara langsung untuk kontrol penuh atas koneksi WhatsApp.

### Fitur Utama

- **Multi-session** — Kelola banyak akun WhatsApp sekaligus
- **QR Code & Pairing Code** — Dua metode pairing: scan QR atau masukkan kode pairing
- **Auto-restore** — Session tersimpan otomatis terkoneksi ulang saat server restart
- **Auth state di filesystem** — Kredensial disimpan di folder `sessions/` per session
- **11 endpoint REST** — Session management dan pengiriman pesan

---

## Tech Stack

| Komponen | Library |
|----------|---------|
| HTTP Framework | [Hono](https://hono.dev/) v4 |
| Server Runtime | [@hono/node-server](https://www.npmjs.com/package/@hono/node-server) v2 |
| WhatsApp Library | [@whiskeysockets/baileys](https://github.com/WhiskeySockets/Baileys) v7 |
| Validasi | [Zod](https://zod.dev/) v4 |
| QR Code | [qrcode](https://www.npmjs.com/package/qrcode) |
| Env Loader | [dotenv](https://www.npmjs.com/package/dotenv) |
| TypeScript Runtime | [tsx](https://tsx.is/) |
| Package Manager | npm / pnpm |

---

## Struktur Proyek

```
new/
├── .env.example              # Template environment variables
├── .gitignore
├── package.json
├── tsconfig.json
├── README.md                 # ← Dokumentasi ini
└── src/
    ├── index.ts              # Entry point — setup Hono, middlewares, routes
    ├── env.ts                # Zod schema untuk environment variables
    ├── lib/
    │   └── sessions.ts       # Session manager (Map<string, WASocket>)
    ├── controllers/
    │   ├── session.ts        # Endpoint /session/*
    │   └── message.ts        # Endpoint /message/*
    ├── middlewares/
    │   ├── key.middleware.ts         # API key authentication
    │   ├── error.middleware.ts       # Global error handler
    │   ├── notfound.middleware.ts    # 404 handler
    │   └── validation.middleware.ts  # Zod validation wrapper
    └── errors/
        └── index.ts          # ApplicationError class
```

---

## Prasyarat

- **Node.js** ≥ 20
- **npm** atau **pnpm**

---

## Instalasi & Menjalankan

### 1. Clone & Install

```bash
cd new
npm install
```

### 2. Setup Environment

Salin `.env.example` menjadi `.env`:

```bash
cp .env.example .env
```

Isi file `.env`:

```env
NODE_ENV=DEVELOPMENT
KEY=rahasiakamu
PORT=5001
```

> Jika `KEY` dikosongkan, autentikasi dinonaktifkan — semua endpoint dapat diakses tanpa API key.

### 3. Jalankan (Development)

```bash
npm run dev
```

Server akan berjalan di `http://localhost:5001`. Console akan menampilkan:

```
Server is running on http://localhost:5001
```

### 4. Jalankan (Production)

```bash
npm run start
```

---

## Environment Variables

| Variabel | Tipe | Default | Deskripsi |
|----------|------|---------|-----------|
| `NODE_ENV` | `DEVELOPMENT` \| `PRODUCTION` | `DEVELOPMENT` | Mode environment. `PRODUCTION` menyembunyikan detail error. |
| `KEY` | `string` | `""` | API key untuk autentikasi. Kosongkan untuk nonaktifkan auth. |
| `PORT` | `number` | `5001` | Port HTTP server. |
| `WA_VERSION` | `string` | _(kosong)_ | Override versi WhatsApp Web, format `2.3000.1056633114`. Kosongkan agar versi terbaru diambil otomatis. |

---

## Deploy ke Production

### Menggunakan PM2

[PM2](https://pm2.keymetrics.io/) adalah process manager yang direkomendasikan:

```bash
# Install PM2
npm install -g pm2

# Jalankan aplikasi
pm2 start src/index.ts --name wa-gateway --interpreter tsx

# Simpan daftar proses untuk auto-start saat reboot
pm2 save
pm2 startup
```

### Menggunakan systemd (Linux)

Buat file service `/etc/systemd/system/wa-gateway.service`:

```ini
[Unit]
Description=WA Gateway v5
After=network.target

[Service]
Type=simple
User=your-user
WorkingDirectory=/path/to/new
ExecStart=/usr/bin/npx tsx src/index.ts
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable wa-gateway
sudo systemctl start wa-gateway
```

### Menggunakan Docker

```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --production
COPY . .
RUN npm run build  # jika ada build step
EXPOSE 5001
CMD ["npx", "tsx", "src/index.ts"]
```

### Reverse Proxy (Nginx)

```nginx
server {
    listen 80;
    server_name wa-gateway.example.com;

    location / {
        proxy_pass http://127.0.0.1:5001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}
```

---

## Autentikasi

Endpoint yang memerlukan autentikasi ditandai dengan 🔐. Kirim API key melalui **query parameter** atau **header**:

**Query parameter:**
```
GET /session?key=rahasiakamu
```

**Header:**
```
POST /message/send-text
Header: key: rahasiakamu
```

---

## Dokumentasi API

### Base URL

```
http://localhost:5001
```

### Format Response

Semua response mengembalikan JSON dengan struktur:

```json
{
  "data": { ... }
}
```

Pada error:

```json
{
  "message": "Deskripsi error"
}
```

---

### Session

#### 1. Cek Koneksi Server

```
GET /session/check-connection
```

> Tidak memerlukan autentikasi. Berguna untuk health check.

**Response (200):**
```json
{
  "data": true
}
```

---

#### 2. Daftar Semua Session 🔐

```
GET /session
```

**Response (200):**
```json
{
  "data": [
    {
      "id": "session1",
      "connected": true,
      "user": {
        "id": "6281234567890@s.whatsapp.net",
        "name": "Nama User"
      }
    }
  ]
}
```

---

#### 3. Mulai Session (QR Code) 🔐

```
POST /session/start
```

**Request Body (JSON):**
```json
{
  "session": "mysession",
  "pairingCode": false
}
```

| Field | Tipe | Wajib | Deskripsi |
|-------|------|-------|-----------|
| `session` | `string` | ✅ | ID unik untuk session |
| `pairingCode` | `boolean` | ❌ | `true` untuk pairing code, default: QR |
| `phoneNumber` | `string` | ❌ | Nomor HP (wajib jika `pairingCode: true`) |

**Response — Mendapatkan QR (200):**
```json
{
  "qr": "2@WXrcqB1sGZ..."
}
```

**Response — Sudah terkoneksi (200):**
```json
{
  "data": {
    "message": "Connected"
  }
}
```

**Response — Session sudah ada (400):**
```json
{
  "message": "Session already exist"
}
```

---

#### 4. Mulai Session (Pairing Code) 🔐

```
POST /session/start
```

**Request Body (JSON):**
```json
{
  "session": "mysession",
  "pairingCode": true,
  "phoneNumber": "6281234567890"
}
```

**Response (200):**
```json
{
  "pairingCode": "ABCD1234"
}
```

> Masukkan kode pairing di WhatsApp: **Perangkat Tertaut** → **Tautkan dengan kode**.

---

#### 5. Mulai Session — Halaman QR (Browser) 🔐

```
GET /session/start?session=mysession
```

> Buka URL ini di browser untuk melihat QR code sebagai gambar HTML. Berguna untuk demo atau dashboard.

---

#### 6. Logout / Hapus Session 🔐

```
DELETE /session/logout
POST /session/logout
GET /session/logout?session=mysession
```

> Mendukung semua HTTP method. Session bisa dikirim via query parameter atau JSON body.

**Query:**
```
/session/logout?session=mysession
```

**Body (JSON):**
```json
{
  "session": "mysession"
}
```

**Response (200):**
```json
{
  "data": "success"
}
```

---

#### 7. Detail Session 🔐

```
GET /session/details?session=mysession
```

**Response (200):**
```json
{
  "data": {
    "id": "6281234567890@s.whatsapp.net",
    "name": "Nama User"
  }
}
```

---

### Message

#### 8. Kirim Pesan Teks 🔐

```
POST /message/send-text
GET /message/send-text?session=mysession&to=628xxx&text=Halo
```

**Request Body (JSON):**
```json
{
  "session": "mysession",
  "to": "6281234567890",
  "text": "Halo, ini pesan dari WA Gateway!"
}
```

| Field | Tipe | Wajib | Deskripsi |
|-------|------|-------|-----------|
| `session` | `string` | ✅ | ID session |
| `to` | `string` | ✅ | Nomor tujuan (dengan atau tanpa `@s.whatsapp.net`) |
| `text` | `string` | ✅ | Isi pesan teks |

**Response (200):**
```json
{
  "data": {
    "key": {
      "remoteJid": "6281234567890@s.whatsapp.net",
      "id": "BAE5...",
      ...
    },
    "message": { ... }
  }
}
```

---

#### 9. Kirim Gambar 🔐

```
POST /message/send-image
```

**Request Body (JSON):**
```json
{
  "session": "mysession",
  "to": "6281234567890",
  "text": "Caption gambar",
  "image_url": "https://example.com/gambar.jpg"
}
```

| Field | Tipe | Wajib | Deskripsi |
|-------|------|-------|-----------|
| `session` | `string` | ✅ | ID session |
| `to` | `string` | ✅ | Nomor tujuan |
| `text` | `string` | ✅ | Caption / teks pendamping |
| `image_url` | `string` | ✅ | URL gambar yang dapat diakses publik |

**Response (200):**
```json
{
  "data": {
    "key": { ... },
    "message": { ... }
  }
}
```

---

#### 10. Kirim Dokumen 🔐

```
POST /message/send-document
```

**Request Body (JSON):**
```json
{
  "session": "mysession",
  "to": "6281234567890",
  "text": "Caption dokumen",
  "document_url": "https://example.com/file.pdf",
  "document_name": "Dokumen Penting.pdf"
}
```

| Field | Tipe | Wajib | Deskripsi |
|-------|------|-------|-----------|
| `session` | `string` | ✅ | ID session |
| `to` | `string` | ✅ | Nomor tujuan |
| `text` | `string` | ✅ | Caption / teks pendamping |
| `document_url` | `string` | ✅ | URL dokumen publik |
| `document_name` | `string` | ✅ | Nama file yang tampil di WhatsApp |

**Response (200):**
```json
{
  "data": {
    "key": { ... },
    "message": { ... }
  }
}
```

---

#### 11. Cek Nomor WhatsApp 🔐

```
GET /message/check-number?session=mysession&number=6281234567890
```

**Response (200):**
```json
{
  "data": true
}
```

> `true` — nomor terdaftar di WhatsApp. `false` — nomor tidak terdaftar.

---

## Manajemen Session

### Cara Kerja

Setiap session WhatsApp disimpan di folder `sessions/{sessionId}/` dalam bentuk file kredensial Baileys. Session manager (`src/lib/sessions.ts`) mengelola koneksi dengan:

1. **`startSession(id)`** — Membuat koneksi WebSocket baru via `makeWASocket` dengan `useMultiFileAuthState` untuk menyimpan/memuat kredensial
2. **`getSession(id)`** — Mengembalikan instance socket yang aktif
3. **`getAllSessions()`** — Mengembalikan daftar semua session beserta status koneksi
4. **`deleteSession(id)`** — Logout dan hapus folder session
5. **`loadSavedSessions()`** — Saat server start, scan folder `sessions/` dan koneksi ulang session yang tersimpan

### Reconnect Otomatis

Koneksi yang terputus (mis. `408 connectionLost`, `515 restartRequired` setelah pairing, `428 connectionClosed`) akan dicoba ulang otomatis dengan backoff eksponensial (1s → 30s, maksimal 10 percobaan).

Kode status yang **tidak** di-reconnect:

| Status | Perilaku |
|--------|----------|
| `401 loggedOut` | Kredensial tidak berlaku lagi. Session dihapus dari memori dan ditandai basi; panggil `/session/start` untuk pairing ulang (folder kredensial lama dibersihkan otomatis) |
| `440 connectionReplaced` | Ada proses/perangkat lain yang mengambil alih session; reconnect hanya akan saling rebut |
| QR kedaluwarsa tanpa penunggu | Socket dihentikan, bukan di-reconnect berulang |

### Auto-restore

Saat server restart, semua session yang pernah terkoneksi akan otomatis tersambung kembali tanpa perlu scan QR ulang. Kredensial disimpan di `sessions/{id}/creds.json`.

Jika kredensial ternyata sudah tidak berlaku, restore hanya mencatat peringatan dan **tidak menghapus** kredensial. Pairing ulang baru dilakukan saat Anda memanggil `/session/start`.

### Pairing Code

`requestPairingCode()` hanya bisa dipanggil setelah handshake noise selesai. Karena itu kode pairing diminta pada event QR pertama, bukan langsung setelah socket dibuat. Jika permintaan kode gagal, endpoint otomatis fallback ke QR.

Bila nomor sudah menerima kode tetapi belum dikonfirmasi, permintaan `/session/start` berikutnya mengembalikan kode yang sama agar tidak menimpa kode yang sedang diketik di HP.

### Backup Session

Untuk memindahkan session ke server lain, cukup salin folder `sessions/{sessionId}/`. **Jangan share folder ini** — folder ini berisi kredensial WhatsApp Anda.

---

## Error Handling

### Format Error

Semua error dikembalikan sebagai JSON:

```json
{
  "message": "Deskripsi error"
}
```

### Daftar Status Code

| Status | Kondisi |
|--------|---------|
| `200` | Sukses |
| `400` | Validasi gagal / session tidak ditemukan / session sudah ada |
| `401` | API key tidak valid atau tidak disertakan |
| `404` | Route tidak ditemukan |
| `500` | Internal server error |

### Contoh Error

**Validasi gagal (400):**
```json
{
  "message": "Required field 'session' on json"
}
```

**Unauthorized (401):**
```json
{
  "message": "Unauthorized"
}
```

**Session tidak ditemukan (400):**
```json
{
  "message": "Session does not exist"
}
```

> Pada mode `NODE_ENV=PRODUCTION`, error 500 akan mengembalikan pesan generik: `"Something went wrong, please try again later!"`

---

## Catatan

1. **Jangan commit folder `sessions/`** — folder ini sudah di-`.gitignore` dan berisi kredensial WhatsApp pribadi.
2. **Nomor telepon** dapat dikirim dengan atau tanpa `@s.whatsapp.net` suffix. Gateway akan otomatis menambahkannya.
3. **Gambar dan dokumen** harus dapat diakses publik (URL) — gateway tidak menerima upload file langsung.
4. **Pairing code hanya tersedia** untuk nomor yang sudah memiliki akun WhatsApp. Jika pairing code gagal, server akan fallback ke QR code.
5. **Rate limiting** tidak diterapkan secara bawaan. Untuk production, gunakan reverse proxy (Nginx/Caddy) atau middleware Hono tambahan.
6. Baileys menggunakan protokol WhatsApp Web. Pastikan koneksi internet stabil. Koneksi akan otomatis reconnect jika terputus (kecuali logout / akun dikeluarkan).
7. **Node.js ≥ 20** wajib — Baileys v7 dan `@hono/node-server` v2 tidak mendukung Node.js di bawah 20. Versi `@whiskeysockets/baileys` yang dipakai adalah `7.0.0-rc14` (tag `latest` di npm; v6 tersedia di tag `legacy`).
