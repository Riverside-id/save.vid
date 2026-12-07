# Arsitektur & Hasil Investigasi

Dokumen ini mencatat **keputusan arsitektur Social Saver dan alasannya**, berdasarkan pengujian nyata (23 Nov 2026).

## Ringkasan

```
Browser ──POST /api/resolve──▶ Vercel Python Function (api/resolve.py, yt-dlp)   ← Instagram, Pinterest, YouTube
        ──POST /api/tiktok───▶ Next.js Route Handler (Node)                      ← TikTok
        ◀── JSON: metadata + token media bertanda tangan (HMAC, kedaluwarsa)

Browser ──GET /api/media?t=…──▶ Next.js Route Handler (Node) ──stream──▶ CDN platform
        ──POST /api/zip───────▶ Next.js Route Handler (Node) ──stream ZIP──▶ CDN platform
        ──GET /api/media?t=…──▶ (YouTube) ffmpeg menggabung 2 stream ──stream MP4──▶ CDN YouTube (per 10 MB)
```

- **Tidak ada penyimpanan.** Media di-stream langsung dari CDN platform ke pengguna; tidak ada file yang ditulis ke disk/penyimpanan permanen.
- **Klien tidak pernah mengirim URL CDN.** Klien hanya memegang *token* yang ditandatangani server (HMAC-SHA256, `MEDIA_TOKEN_SECRET`). Proxy memverifikasi tanda tangan, masa berlaku, allowlist host, dan tipe konten. Tanpa token yang sah, tidak ada request keluar → mencegah SSRF / open proxy.

## Instagram — yt-dlp di Vercel Python Function

| Opsi | Hasil investigasi |
|---|---|
| **yt-dlp (library) di Python Function** ✅ dipilih | Reel, video, foto, dan carousel publik berhasil diekstrak tanpa login. Ekstraktor dirawat komunitas → saat Instagram berubah cukup *bump* versi di `requirements.txt`. Ukuran paket kecil (jauh di bawah batas 500 MB Python Function). |
| Menulis ekstraktor sendiri (meniru API internal Instagram) | Ditolak: rapuh, dan meniru header/aplikasi internal termasuk akses yang tidak sah. |
| gallery-dl | Tidak dipakai: dukungan Instagram-nya pada praktiknya mengandalkan cookie login, sedangkan proyek ini dilarang menyimpan/memakai cookie pengguna. |
| yt-dlp sebagai binary (`yt-dlp_linux`) di Node | Ditolak: build resmi membawa `curl_cffi` (impersonasi browser) yang tidak boleh kita pakai, dan menambah cold start. |

Pengerasan (hardening) di `api/_lib/ytdlp_runner.py`:
- `allowed_extractors=["Instagram"]` → ekstraktor *generic* tidak pernah jalan, jadi yt-dlp tidak bisa diarahkan ke URL sembarang.
- Hanya URL kanonik yang dibangun ulang dari shortcode tervalidasi yang diteruskan (query/fragment dibuang).
- Tanpa cookie, tanpa login, tanpa cache dir, tanpa komentar, `curl_cffi` **tidak** di-install (tanpa impersonasi).
- Timeout keseluruhan (default 22 s) + `socket_timeout`.

Normalisasi (`api/_lib/instagram.py`) hanya menawarkan yang benar-benar ada:
- **Video:** file MP4 progresif (video+audio) asli dari CDN. Rendisi DASH *video-only* hanya ditawarkan bila postingan memang tidak punya audio (tidak ada yang hilang).
- **Foto:** kandidat ukuran penuh saja (tanpa versi kecil). Bila Instagram tidak menyertakan ukuran, kandidat terakhir (ukuran penuh) dipakai dan diberi label *Full size* — ukuran tidak dikarang.
- File proxy diverifikasi **identik byte-per-byte** dengan unduhan langsung dari CDN (MD5 sama).

## Pinterest — yt-dlp di Python Function (sama dengan Instagram)

- yt-dlp membaca pin lewat endpoint web Pinterest untuk pengunjung tanpa login (`unauth_react_main_pin`) — tanpa cookie, login, atau impersonasi. Diuji nyata dengan pin publik dari berbagai situs negara (termasuk `id.pinterest.com`).
- Pin video: satu MP4 progresif terbaik (audio terverifikasi); HLS dilewati; di antara resolusi yang sama, file asli tanpa akhiran tier `_tN` dipilih.
- Pin video yang oleh Pinterest hanya dicantumkan sebagai HLS: MP4 progresif dengan hash path yang sama (`/videos/mc/720p/aa/bb/cc/<hash>.mp4`) dicari di CDN Pinterest dan **hanya ditawarkan setelah probe** (Range 1 KB, harus 200/206 + `video/mp4`). Jika tidak ada, pengguna mendapat pesan jujur dan hanya cover image — tidak pernah tombol palsu.
- Pin gambar: file `originals` (unggahan asli, ukuran penuh). Thumbnail berukuran kotak tetap seperti `600x315` (crop) tidak pernah dipilih.
- Short link `pin.it` diekspansi hop demi hop (`api/_lib/redirects.py`): setiap host divalidasi allowlist + IP publik, hasil akhir harus URL pin yang valid.
- Pin yang hanya menyematkan video YouTube/Vimeo ditolak — yt-dlp dibatasi ke ekstraktor Pinterest saja.

## YouTube — yt-dlp di Python Function, digabung di Node (7 Des 2026)

Temuan pengujian (video Creative Commons "Big Buck Bunny", dari IP residensial):
1. yt-dlp membaca video publik tanpa login/cookie. **Tanpa JavaScript runtime** (opsi `js_runtimes: {}`), yt-dlp memakai klien YouTube yang tidak memerlukan pemecahan tantangan *player JS*; format H.264 hingga 1080p dan audio AAC tetap tersedia.
2. YouTube **tidak lagi** menyediakan file berisi gambar + suara sekaligus: semua format adalah *video-only* atau *audio-only*.
3. URL file YouTube terikat ke IP yang membacanya (`ip=` di URL).
4. Mengunduh satu file utuh dalam satu request dibatasi kira-kira sekecepatan pemutaran (file 360p 10 menit: 280 s, terpotong oleh timeout). Per rentang 10 MB (cara pemutar YouTube sendiri; yt-dlp menandai format ini dengan `http_chunk_size` = 10 MiB) kecepatannya penuh: 28,5 MB dalam 6,8 s, 160,7 MB dalam 49,9 s.

Desain:
- `api/_lib/youtube.py`: hanya H.264 MP4 *video-only* (diputar di mana saja; VP9/AV1, termasuk 1440p/4K, tidak ditawarkan), satu per kualitas (maks. 4, frame rate tertinggi), dipasangkan dengan track AAC asli (bahasa asli, bukan versi DRC). Token berisi dua URL: `u` (video) dan `a` (audio). Kualitas yang (video + audio) > `MAX_MEDIA_MB` tidak ditawarkan dan disebut di *notice*. Live, premiere, DRM, privat/member/berbayar ditolak dengan pesan jelas.
- `lib/server/merge.ts`: ffmpeg membaca kedua stream dari pipe (fd 3 & 4), `-c copy` (tanpa encode ulang), menulis **fragmented MP4** ke stdout → unduhan langsung mulai, tidak ada file di disk. Bila input putus, batas ukuran habis, ffmpeg gagal, atau timeout (`MERGE_TIMEOUT_SECONDS`), stream respons **error** (bukan selesai normal), jadi file terpotong tidak pernah terlihat utuh.
- `lib/server/upstream.ts` (`fetchChunked`): file di `*.googlevideo.com` dibaca per rentang 10 MiB; tiap rentang lewat pemeriksaan allowlist/redirect/tipe yang sama; rentang yang kurang dari yang diumumkan → error.
- Audio saja: `/api/audio` membaca stream `a` (bukan video). M4A = AAC asli disalin; MP3 = LAME VBR.
- Pratinjau video di halaman tidak ditawarkan untuk YouTube (file baru dibentuk saat diunduh, tidak bisa di-*seek*); thumbnail resmi (`i.ytimg.com`, ukuran terbesar yang benar-benar ada) dipakai sebagai gambar.
- Tidak pernah: login, cookie, PO token, menyamar sebagai browser, menjalankan JavaScript player YouTube, atau mengakali pemeriksaan bot. Bila YouTube meminta "Sign in to confirm you're not a bot", pengguna mendapat `UPSTREAM_BLOCKED` dengan pesan jujur.

**Di Vercel YouTube dimatikan (uji 7 Des 2026).** Dari Vercel (Python Function, region `sin1`), YouTube menjawab *"Sign in to confirm you're not a bot"* dan tidak memberi satu format pun. Melewatinya butuh cookie akun, PO token, atau penyamaran, dan itu semua tidak kami lakukan. Selain itu, karena URL terikat IP, resolver (Python Function) dan proxy (Node Function) harus keluar dari IP yang sama, padahal di Vercel keduanya fungsi terpisah.

Karena itu ada saklar `YOUTUBE_ENABLED`. Sejak 7 Des 2026 YouTube **dijeda** atas keputusan pemilik: default mati di mana pun, hidup hanya dengan `YOUTUBE_ENABLED=1`.
- `api/_lib/config.py` → resolver langsung menjawab `UNSUPPORTED_URL` "YouTube downloads are turned off for now…" tanpa menghubungi YouTube.
- `next.config.ts` → `NEXT_PUBLIC_YOUTUBE_ENABLED` diisi saat build (`lib/features.ts`): tab YouTube, jawaban FAQ YouTube dan baris YouTube di tabel dukungan disembunyikan; teks halaman dan metadata hanya menyebut Instagram, TikTok, Pinterest. Link YouTube yang ditempel tetap dikenali dan langsung diberi pesan yang sama (tanpa request ke server, tab tidak berpindah).
- Di server lain yang tidak diblokir, bot check tetap dilaporkan jujur: untuk YouTube `ignore_no_formats_error` = False, jadi alasan dari YouTube ("not a bot", captcha, kunci wilayah) menjadi pesan yang jelas, bukan "no MP4 found".

Agar YouTube bisa online, resolver dan proxy perlu berjalan di **satu host** yang IP-nya tidak diblokir YouTube (worker terpisah, lihat di bawah), lalu `YOUTUBE_ENABLED=1` di sana. Uji calon server dulu dengan `python3 scripts/youtube_host_check.py` (± 1 menit; memakai kode resolver yang sama, lalu membaca 10 MiB video + audio seperti proxy; hasil `PASS` / `BLOCKED` / `FAIL`). Di MacBook developer (IP rumahan, 7 Des 2026): `PASS`, ± 4 MB/s.

## TikTok — Node, satu sesi per unduhan

Temuan pengujian:
1. Client yang **menyamar sebagai Chrome** (UA palsu / TLS Python) mendapat halaman tantangan bot (± 1,4 KB).
2. Client dengan **User-Agent jujur** (`SocialSaver/0.1`) mendapat halaman publik lengkap berisi data postingan.
3. URL video TikTok hanya berlaku bersama cookie sesi anonim yang diberikan TikTok pada respons halaman itu (tanpa cookie → 403).
4. Ekstraktor TikTok di yt-dlp menyertakan pemecah tantangan WAF (*proof-of-work*) dan header acak anti-deteksi → **tidak dipakai**.

Desain (`lib/server/tiktok.ts`, `app/api/tiktok/route.ts`):
- Membaca halaman publik sekali dengan UA jujur, mengambil data yang disematkan TikTok.
- Token TikTok berisi URL **postingan** (bukan URL CDN). Saat unduh, proxy membaca ulang postingan dalam sesinya sendiri (cache 60 s per instance) lalu men-stream file. Ini juga mengatasi fakta bahwa resolver dan proxy bisa berjalan di instance berbeda.
- Tidak pernah: menyamar sebagai browser, memecahkan tantangan bot, login, atau memakai cookie pengguna. Jika TikTok mengirim tantangan bot, pengguna mendapat pesan jujur (`UPSTREAM_BLOCKED`).
- **Watermark:** hanya sumber `bitrateInfo` / `playAddr`. `downloadAddr` tidak pernah ditawarkan — diverifikasi frame-per-frame bahwa TikTok menambahkan overlay watermark bergerak pada `downloadAddr`, sedangkan `playAddr` tidak. Logo yang merupakan bagian dari rekaman asli kreator tetap ada (kami tidak mengedit karya orang lain).

## Video → audio (semua platform)

- `GET /api/audio?t=<token video>&f=mp3|m4a` memakai jalur media yang sama (`openMedia`: token HMAC, allowlist, sesi TikTok, batas ukuran), jadi berlaku untuk Instagram, TikTok, Pinterest, dan YouTube (stream audionya sendiri).
- ffmpeg dari paket `ffmpeg-static` (`serverExternalPackages` + `outputFileTracingIncludes` agar binary ikut ter-deploy).
- Video ditulis ke folder sementara privat (agar MP4 dengan indeks di akhir tetap bisa dibaca), dikonversi, dibaca, lalu folder **langsung dihapus**.
- MP3: LAME VBR `-q:a 2` (± 190 kbps). M4A: trek AAC asli disalin tanpa encode ulang (fallback encode AAC bila codec tidak bisa disalin).
- Video tanpa trek audio → `422 NO_AUDIO` dengan pesan jujur; UI tidak menampilkan tombol audio untuk video yang diketahui tanpa suara.

## Batas Vercel yang diperhitungkan

| Batas | Nilai (dok. Vercel, 2026) | Penanganan |
|---|---|---|
| Ukuran body respons | 4,5 MB, **kecuali respons streaming** | Semua media & ZIP di-stream (`ReadableStream`), tidak di-buffer. |
| Durasi maksimum | Hobby 300 s (Fluid compute) | `maxDuration = 300` untuk `/api/media` & `/api/zip`; 30 s untuk resolver. |
| Ukuran bundle Python | 500 MB | yt-dlp saja (± belasan MB). |
| Ukuran file | — | `MAX_MEDIA_MB` (default 250), `MAX_ZIP_MB` (300), `MAX_ZIP_ITEMS` (20); dicek dari `Content-Length` dan dihitung ulang saat streaming. |

### Kapan butuh worker terpisah?
Untuk video sangat besar (> beberapa ratus MB), lalu lintas tinggi, atau bila Instagram/TikTok memblokir IP datacenter Vercel. Rancangan alternatif yang kompatibel:
- Jalankan **resolver yang sama** (`api/_lib`, tanpa perubahan) sebagai service kecil (mis. FastAPI/uvicorn di Railway/Fly/Render/VPS) dan proxy media Node di host yang sama, tetap memakai kontrak token yang sama.
- Untuk penyimpanan sementara (mis. jika perlu *muxing* video+audio DASH dengan ffmpeg): tulis ke object storage dengan **TTL pendek** (mis. Vercel Blob/S3 lifecycle 1 jam) dan berikan URL bertanda tangan — jangan menyimpan permanen.

## Keamanan

- Validasi & kanonikalisasi URL (allowlist domain + pola path) di klien **dan** server.
- Pencegahan SSRF: tidak ada URL dari klien yang di-fetch; allowlist host CDN; setiap redirect divalidasi ulang (`redirect: "manual"`); literal IP ditolak; hanya `https`.
- Rate limiting per IP (hash, bukan IP mentah): Upstash Redis bila dikonfigurasi, jika tidak in-memory per instance (*best effort*).
- Timeout di semua panggilan keluar; batas ukuran file; sanitasi nama file (`Content-Disposition` ASCII + RFC 5987).
- Respons media: `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`, tolak hotlink lintas situs (`Sec-Fetch-Site`).
- Endpoint POST memeriksa `Origin`. Log tidak menyimpan URL atau IP pengguna.
- Tidak ada password/cookie pengguna yang diminta atau disimpan; tidak ada akses ke konten privat.
