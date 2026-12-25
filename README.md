# Lyricsdev generator

Ubah lirik lagu menjadi video vertikal (9:16) bergaya editor kode (jendela VS Code, kamera zoom, squiggle error, terminal). Masukkan judul lagu dan rentang waktu, hasilnya diupload dan dikembalikan sebagai URL.

Project ini berjalan sebagai server Node biasa, cocok untuk panel Pterodactyl, VPS, atau lokal.

## Struktur

```
.
├── server.js               Server HTTP: halaman web, /api/lyricsdev, /api/session
├── start.js                Launcher pm2 (isi file utama panel dengan ini)
├── ecosystem.config.js     Konfigurasi pm2
├── setting.js              Semua konfigurasi (tanpa environment variable)
├── api/
│   ├── lyricsdev.js        Cari lagu, ambil lirik, render, upload
│   └── session.js          Sesi API key lewat cookie HttpOnly
├── Library/
│   ├── Upload.js           Upload file ke server upload
│   ├── Queue.js            Antrean render
│   ├── Render.js           Mesin render video (lirik jadi kode, kamera, ffmpeg)
│   ├── render-worker.js    Proses anak yang menjalankan render
│   ├── Cookie.js           Parse dan buat cookie
│   └── fonts/              Font video (DejaVu Sans Mono) dan fonts/fallback/ untuk aksara non-Latin
├── public/
│   ├── index.html
│   ├── style.css
│   ├── favicon.svg, favicon.ico, icon-*.png, apple-touch-icon.png, og-image.png
│   ├── robots.txt, sitemap.xml, site.webmanifest
└── package.json
```

## Menjalankan di Pterodactyl

1. **Egg dan resource.** Pakai egg Node.js berbasis Debian (yolks Node 18, 20, atau 22). Disarankan RAM 2048 MB, CPU 100% (1 core) atau lebih, disk 1 GB. Render video memakai CPU dan RAM cukup besar.
2. **Upload.** Di File Manager, upload `lyricsdev-generator.zip`, lalu Unarchive. Pastikan `server.js` dan `package.json` ada di root server (`/home/container`), bukan di dalam subfolder.
3. **Startup.** Di tab Startup, isi variabel file utama (namanya berbeda tiap egg: `JS_FILE`, `MAIN_FILE`, atau command) dengan `start.js` (menjalankan server lewat pm2, lihat bagian pm2). Tanpa pm2, isi dengan `server.js`. Jika egg tidak menjalankan `npm install` otomatis, buka Console dan jalankan `npm install` sekali, atau ubah command menjadi `npm install && node server.js`. Download `ffmpeg-static` butuh internet dari server.
4. **Port.** Server otomatis memakai port allocation utama dari panel. Buka `http://IP:PORT`. Untuk domain dan HTTPS, arahkan reverse proxy (Nginx, Cloudflare Tunnel, dan sejenisnya) ke `IP:PORT`.
5. **Isi `setting.js`.** Terutama `uploadHeaders` (pengganti `site.internalHeaders()` di bot-mu). Simpan, lalu Restart.
6. **Cek.** Buka `http://IP:PORT/api/lyricsdev?ping=1`. `ffmpeg` dan `font` harus `true`.

Menjalankan lokal atau di VPS: `npm install` lalu `npm start`.

## pm2 (restart otomatis saat memori penuh)

`start.js` menjalankan server lewat `pm2-runtime` memakai `ecosystem.config.js`. pm2 sudah ada di `dependencies`, jadi cukup `npm install`.

- **Crash atau berhenti sendiri:** pm2 menyalakan ulang otomatis, dengan jeda bertahap agar tidak looping cepat.
- **Restart halus saat idle:** jika memori server utama melewati 80% dari `maxMemoryMB` dan tidak ada render berjalan atau menunggu, server keluar dengan rapi lalu dinyalakan pm2.
- **Restart paksa:** jika memori server utama tetap melewati `maxMemoryMB`, pm2 me-restart proses.
- **Mengisi `maxMemoryMB`:** render berjalan di proses terpisah (lihat bagian Memori dan render), jadi server utama ringan. Default 800 sudah cukup untuk RAM panel berapa pun.
- **Cek:** buka `/api/lyricsdev?ping=1`. Ada `pm2: true`, `memoryMB`, dan `uptimeDetik`.
- **Tanpa panel:** `npm run pm2` menjalankan hal yang sama.

Jika pm2 belum terpasang, `start.js` tetap menjalankan server langsung dan menulis peringatan di Console.

## Tampilan video dan bahasa

- **Teks di dalam video berbahasa Inggris** (PROBLEMS, OUTPUT, TERMINAL, CONSOLE, pesan error dan warning, status bar). Halaman web sendiri tetap berbahasa Indonesia.
- **Popup autocomplete** (gaya IntelliSense) muncul di bawah caret saat sebuah kata sedang diketik. Isinya pasangan kata dari lirik, misalnya `way_didnt` dan `to_way()`.
- **Lirik multi-bahasa:** Hindi dan aksara India lain, Arab, Thai, Korea, Jepang, China, serta Latin, Cyrillic, Yunani, dan Ibrani. Posisi teks diukur dari lebar font sebenarnya (huruf CJK lebar ganda, tanda Thai dan Hindi tanpa lebar), pengetikan per suku kata/grapheme, dan lirik tanpa spasi (Jepang, China, Thai) dipecah per kata dengan dictionary ICU. Kata dari aksara tanpa huruf kapital digabung dengan `_`.
- **Font cadangan** ada di `Library/fonts/fallback/` (FreeSans untuk Hindi, Bengali, Tamil, Loma untuk Thai, Noto Sans CJK untuk Korea, Jepang, China, dan Unifont untuk aksara langka). Semua file `.ttf`, `.otf`, `.ttc` di folder itu dipakai sebagai fallback per glyph, diurutkan menurut nama. Untuk aksara lain, cukup taruh file font di sana. Font ini hanya dimuat di proses render.
- **Zoom tanpa goyang:** zoom in dan zoom out memakai dua tahap smoothing berantai (mulai dan berhenti lembut, tanpa overshoot atau pantulan), tanpa roll, napas zoom, atau goyangan sinus. Shot lebar dikunci. Pergantian sudut miring kamera hanya terjadi saat zoom sedang diam dan tidak ada zoom yang akan dimulai dalam 2,6 detik. Lompatan besar (zoom dekat langsung ke shot akhir) dibuat lebih lambat agar lajunya sama. Tidak ada watermark di video.
- **Kamera lebih halus:** posisi, scroll, zoom, dan pose kamera memakai dua tahap smoothing, ditambah motion blur dari beberapa sub-frame (`motionBlur` dan `motionShutter` di `setting.js`). Motion blur menambah beban CPU, jadi turunkan `motionBlur` ke 1 atau 2 jika render terasa lambat.

## Memori dan render

Render video berjalan di **proses anak** (`Library/render-worker.js`), bukan di server utama.

- Memori render dikembalikan ke sistem begitu video selesai, jadi tidak menumpuk antar request.
- Garbage collector dipaksa jalan tiap 2 detik selama render, dan memori dicatat di Console tiap 10 detik video, contoh `[render] frame 300/900 rss=412MB heap=60MB ext=130MB`. Jika angka `rss` terus naik, kirim potongan lognya.
- Batas memori **satu render** adalah `renderMemoryMB`. Jika terlewati, render itu dibatalkan dengan balasan 503 dan server tetap hidup.
- Jika proses render dimatikan paksa oleh sistem (OOM, tampil sebagai `Killed` di Console), yang mati hanya proses anak. Pengguna menerima pesan "Proses render dihentikan (SIGKILL)", dan server utama tidak ikut mati.
- Rumus `renderMemoryMB`: (RAM panel x 0.7 - 400) / `maxConcurrent`. Contoh RAM 5 GB dan `maxConcurrent` 2: sekitar 1600.

## Konfigurasi (`setting.js`)

| Kunci | Default | Keterangan |
| --- | --- | --- |
| `port` | `3001` | Harus sama dengan port allocation di panel. 0 = otomatis dari panel (`SERVER_PORT` atau `PORT`), cadangan 3000 |
| `host` | `0.0.0.0` | Alamat listen |
| `maxConcurrent` | `1` | Jumlah render bersamaan. Naikkan hanya jika RAM dan CPU besar |
| `maxQueue` | `5` | Request yang boleh menunggu antrean. Lebihnya dibalas 503 |
| `renderMemoryMB` | `1500` | Batas memori satu render (lihat bagian Memori dan render) |
| `maxMemoryMB` | `800` | Batas memori server utama untuk pm2 (lihat bagian pm2) |
| `memoryCheckMs` | `30000` | Jeda pengecekan memori |
| `budgetMs` | `600000` | Batas total satu request (10 menit) |
| `maxLen` | `60` | Durasi video maksimal (detik) |
| `maxFrames` | `1000` | Batas jumlah frame per video. Durasi maksimal = `maxFrames` / `fps` (1000 frame pada 30 FPS = 33,3 detik). Dipakai bersama `maxLen`, mana yang lebih kecil |
| `fps` | `30` | Frame per detik |
| `motionBlur` | `3` | Jumlah sub-frame per frame untuk motion blur (1 = mati). Makin besar makin halus tetapi lebih berat |
| `motionShutter` | `0.6` | Bagian satu frame yang direkam sebagai blur (0.1 - 1) |
| `lyricsHosts` | 5 host LyricsPlus | Daftar host sumber lirik, ditanya bersamaan |
| `lyricsSource` | `apple,lyricsplus,...` | Urutan sumber lirik yang diminta ke LyricsPlus |
| `lyricsTimeoutMs` | `12000` | Batas waktu tiap host |
| `spotifyApi` | `https://rizkyrohan.ai.id/api/spotifyplay` | Endpoint pencari lagu |
| `uploadBase` | `https://rizkyrohan.ai.id` | Domain server upload |
| `uploadHeaders` | `{}` | Header tambahan upload |

API key tidak ada di kode. Tiap pengguna memasukkan key miliknya dari https://rizkyrohan.ai.id.

## Antrean dan pembatalan

- Render dibatasi `maxConcurrent` agar container tidak kehabisan RAM. Request lain menunggu dan halaman menampilkan "Menunggu antrean".
- Jika klien menutup koneksi (tab ditutup, bot timeout), render yang sedang berjalan dihentikan dan antrean dilepas.
- Jika render ternyata lambat dan mendekati `budgetMs`, frame digandakan (FPS efektif turun) agar tetap selesai.

## API

### Endpoint

```
GET /api/lyricsdev?q=<judul lagu>&duration=<mulai - selesai>
```

`POST` dengan body JSON `{ "q": "...", "duration": "..." }` juga didukung.

| Nama | Wajib | Keterangan |
| --- | --- | --- |
| `x-api-key` | Ya* | API key lewat header. Alternatif: query atau body `key` (kurang disarankan karena bisa tercatat di log), atau cookie sesi dari `/api/session`. Prioritas: header, query/body, cookie |
| `q` | Ya | Judul lagu, boleh disertai artis. Alias: `title`, `judul` |
| `duration` | Tidak | `mulai - selesai` dalam `mm:ss` atau `hh:mm:ss`. Maksimal sesuai `maxFrames` di `setting.js` (default 1000 frame, 33 detik pada 30 FPS), kelebihannya dipotong. Jika kosong, dipakai potongan awal sepanjang batas itu. Alias: `durasi` |
| `stream` | Tidak | `1` untuk progres per baris JSON (lihat bawah) |

Rentang waktu juga bisa ditulis langsung di `q`, contoh `Company - Justin Bieber | 00:00 - 00:30`.

```bash
curl -G "https://lyricsdev.rizkyrohan.ai.id/api/lyricsdev" \
  -H "x-api-key: KEY_KAMU" \
  --data-urlencode "q=Company - Justin Bieber" \
  --data-urlencode "duration=00:00 - 00:30" \
  --max-time 600
```

### Respons sukses (200)

```json
{
  "status": true,
  "creator": "rizkyrohan",
  "result": {
    "videoUrl": "https://.../video.mp4",
    "titleSong": "Company",
    "artistsSong": "Justin Bieber",
    "duration": "00:00 - 00:30"
  }
}
```

`duration` berisi rentang yang benar-benar dipakai setelah dibatasi maksimal dan panjang lagu.

### Respons gagal

```json
{ "status": false, "creator": "rizkyrohan", "message": "Lagu tidak ditemukan" }
```

| Kode | Penyebab |
| --- | --- |
| 400 | `q` kosong, format durasi salah, atau rentang waktu tidak valid |
| 401 | API key kosong atau tidak valid |
| 404 | Lagu, lirik per kata, atau lirik di rentang waktu itu tidak ditemukan |
| 405 | Method tidak didukung |
| 415 | Content-Type bukan JSON pada `POST /api/session` |
| 429 | Limit API key habis |
| 500 | Render, download audio, atau upload gagal |
| 503 | Antrean render penuh |
| 504 | Total waktu proses melebihi `budgetMs` |

### Mode stream dan cek cepat

- `stream=1` mengirim `application/x-ndjson`. Baris `{"event":"progress","message":"Merender video","pct":55}` adalah progres, `{"event":"ping"}` menjaga koneksi, dan baris terakhir berisi hasil seperti respons biasa (ditambah `code` jika gagal). Halaman web memakai mode ini.
- `GET /api/lyricsdev?ping=1` mengembalikan versi Node, status `ffmpeg` dan `font`.

### Sesi

| Request | Keterangan |
| --- | --- |
| `GET /api/session` | Cek sesi. Respons `{ loggedIn, keyHint }` |
| `POST /api/session` | Simpan key. Body JSON `{ "key": "...", "remember": true }`, wajib `Content-Type: application/json` |
| `DELETE /api/session` | Hapus cookie sesi |

Key disimpan sebagai cookie `lyricsdev_key` (HttpOnly, SameSite=Strict, Secure jika diakses lewat HTTPS). Tanpa "Ingat saya" cookie hilang saat browser ditutup, dengan "Ingat saya" bertahan 30 hari. Riwayat 20 video terakhir disimpan di `localStorage` browser.

## SEO dan ikon

- `public/index.html` sudah berisi title, description, canonical, Open Graph, Twitter Card, dan JSON-LD (WebApplication). Domain yang dipakai adalah `https://lyricsdev.rizkyrohan.ai.id`. Jika domainmu berbeda, ganti di `index.html` (canonical, `og:url`, `og:image`, JSON-LD), `public/robots.txt`, dan `public/sitemap.xml`.
- Ikon (logo `<>` seperti di header): `favicon.svg`, `favicon.ico`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`, plus `site.webmanifest`. Gambar pratinjau share ada di `og-image.png` (1200 x 630).
- `robots.txt` mengizinkan halaman utama dan melarang `/api/`. Respons API juga membawa header `X-Robots-Tag: noindex`.
- Agar cepat terindeks: daftarkan domain di Google Search Console (verifikasi DNS lewat Cloudflare), lalu kirim `sitemap.xml` dan gunakan "Request indexing" untuk URL utama. Indeks Google tetap butuh waktu dan tidak bisa dijamin.

## Troubleshooting

| Gejala | Penyebab dan solusi |
| --- | --- |
| `ping`: `ffmpeg: false` | `npm install` belum jalan atau download `ffmpeg-static` gagal. Jalankan `npm install` lagi, atau pasang `ffmpeg` di sistem (server otomatis memakainya jika ada di PATH) |
| `Cannot find module '@napi-rs/canvas-linux-...'` | Egg memakai Alpine (musl) atau arsitektur berbeda. Pakai egg Node.js berbasis Debian, lalu hapus `node_modules` dan `npm install` ulang |
| `Killed` di Console | Proses dimatikan sistem karena RAM habis (OOM). Versi ini menjalankan render di proses anak sehingga server utama tidak ikut mati. Jika masih terjadi, turunkan `renderMemoryMB` dan `maxConcurrent`, kecilkan `maxLen`, dan pakai `start.js` (pm2) agar server menyala lagi otomatis |
| Balasan 503 "Memori render melebihi batas" | Satu render memakai lebih dari `renderMemoryMB`. Coba potongan lebih pendek atau naikkan angkanya jika RAM masih longgar |
| Tidak bisa dibuka dari luar | Pakai IP dan port allocation yang benar, dan port belum dipakai proses lain |
| Terputus lewat Cloudflare | Cloudflare memutus koneksi diam 100 detik. Halaman web memakai mode stream sehingga tetap hidup. Klien API lain sebaiknya memakai `stream=1` juga |

## Batasan

- Lirik diambil dari LyricsPlus (lihat `lyricsHosts` di `setting.js`). Lagu dengan lirik per kata dipakai apa adanya, dan lagu yang hanya punya lirik per baris tetap bisa dirender dengan waktu kata diperkirakan (dibagi rata dalam satu baris).
- Jika audio gagal diunduh, video tetap dibuat tanpa suara.
- Hanya satu proses server per allocation. Antrean berada di memori, jadi hilang saat restart.
