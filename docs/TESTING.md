# Pengujian

## Otomatis

```bash
npm run test       # Vitest: unit + integrasi route (fetch di-mock) + komponen
npm run test:py    # pytest: validasi URL, token, normalizer Instagram, service, handler HTTP
npm run check      # lint + typecheck + semua test + production build
```

Yang dicakup antara lain: validasi URL (termasuk input berbahaya), token HMAC lintas bahasa (vektor di `shared/token-vector.json` dibuat Python, diverifikasi TypeScript), allowlist CDN, redirect ke host terlarang, batas ukuran, Range, rate limit, ZIP (dibuka ulang dan diperiksa isinya), parsing TikTok (memastikan `downloadAddr` ber-watermark tidak pernah dipakai), dan render UI tanpa tombol palsu.

## Uji nyata (lokal, 23 Nov 2026)

Dijalankan dari mesin developer (IP residensial) terhadap postingan publik. **Belum diverifikasi dari IP Vercel** — lakukan setelah deploy preview (lihat bawah).

| Kasus | Hasil |
|---|---|
| Reel Instagram | ✅ MP4 asli; hasil proxy identik byte-per-byte (MD5) dengan unduhan langsung dari CDN |
| Video Instagram | ✅ |
| Foto tunggal Instagram | ✅ JPG ukuran penuh 1080×1350 |
| Carousel Instagram (3 video) | ✅ |
| Carousel Instagram (5 foto) + ZIP | ✅ ZIP berisi 5 JPG 1080×1080 |
| Konversi PNG di browser | ✅ PNG valid 1080×1350 |
| Video TikTok | ✅ MP4 H.264 576×1024 + audio AAC, tanpa overlay watermark TikTok (dibandingkan frame-per-frame dengan versi `downloadAddr`) |
| Slideshow foto TikTok | ✅ 6 foto ukuran asli (mis. 1082×1134, ± 2,3 MB/foto) + ZIP 6 file; diperiksa visual: tanpa logo/username TikTok. Catatan: halaman `/photo/<id>` tidak memuat data, jadi dibaca lewat `/video/<id>` |
| Pin video Pinterest (`id.pinterest.com`) | ✅ MP4 640×1138 / 1080×1920 + audio AAC; versi asli tanpa tier bitrate dipilih (4,2 MB vs tier 1,4–3,0 MB) |
| Pin video Pinterest yang hanya tersedia sebagai HLS | ✅ MP4 ditemukan & diverifikasi di CDN (3,1 MB, 20,67 s = durasi pin, H.264 + AAC) |
| Pin gambar Pinterest | ✅ file `originals` (mis. 600×1400, 533×800); crop 600×315 tidak pernah dipilih |
| Pin Pinterest yang menyematkan Vimeo | ✅ ditolak dengan pesan jelas (tidak mengikuti ke situs lain) |
| Video → audio | ✅ TikTok, Pinterest, Instagram → MP3 & M4A; durasi = durasi video; level suara terukur (bukan hening); reel tanpa suara → `NO_AUDIO`; folder sementara terhapus |
| Range request (seek video) | ✅ 206 Partial Content |
| Token dimodifikasi / hotlink lintas situs / Origin asing | ✅ ditolak (400 / 403 / 403) |

## Uji nyata YouTube (lokal, 7 Des 2026)

Dari mesin developer (IP residensial), `npm run dev`, video Creative Commons "Big Buck Bunny" (`aqz-KE-bpKQ`, 10:35, 1080p60).

| Kasus | Hasil |
|---|---|
| Resolve `https://youtu.be/aqz-KE-bpKQ?si=…` | ✅ 1,6 s; MP4 720p60 / 480p / 360p / 240p ditawarkan; 1080p60 (255 MB) tidak ditawarkan karena di atas batas 250 MB, dan disebut di *notice* |
| Thumbnail | ✅ `maxresdefault.jpg` (diperiksa ada), JPEG |
| Unduh tanpa rentang (versi pertama) | ❌ 360p butuh 280 s dan terpotong di 9:07 oleh timeout: YouTube membatasi kecepatan request satu file utuh → diperbaiki dengan membaca per 10 MB |
| MP4 360p (digabung) | ✅ 28,5 MB dalam 6,8 s; H.264 640×360 + AAC stereo; durasi penuh |
| MP4 720p60 (digabung) | ✅ 160,7 MB dalam 49,9 s; H.264 1280×720 60 fps + AAC; durasi penuh; decode seluruh file tanpa error |
| Audio MP3 & M4A | ✅ durasi penuh, suara terukur (bukan hening); M4A = AAC asli tanpa encode ulang |
| Nama file | ✅ `socialsaver_youtube_aqz-KE-bpKQ_720p60.mp4`; audio tanpa label kualitas (`…_aqz-KE-bpKQ.mp3`) |
| Link channel / playlist / pencarian | ✅ ditolak dengan pesan jelas (juga di validasi klien) |
| Tampilan (desktop & 375 px) | ✅ link YouTube terdeteksi otomatis, pilihan kualitas, tombol MP4/MP3/M4A, tanpa error console |

### YouTube di Vercel (7 Des 2026)

| Kasus | Hasil |
|---|---|
| Resolve di production & preview (`aqz-KE-bpKQ`, `jNQXAC9IVRw`) | ❌ `NO_MEDIA`. Log diagnostik di preview: yt-dlp mendapat *"Sign in to confirm you're not a bot"* dari YouTube, 0 format |
| Tindakan | YouTube dimatikan (`YOUTUBE_ENABLED`): resolver menjawab `UNSUPPORTED_URL` dengan pesan jujur tanpa menghubungi YouTube. Sejak 7 Des 2026 dijeda di mana pun atas keputusan pemilik; YouTube disembunyikan dari halaman |

Tes otomatis penggabungan memakai ffmpeg asli pada file kecil berbentuk seperti stream YouTube (`tests/integration/youtube-merge.test.ts`), termasuk stream yang putus di tengah (unduhan harus gagal, bukan berhenti seolah selesai).

Catatan: header `Content-Length` saat ini tidak diteruskan oleh server Next.js lokal untuk respons streaming (unduhan tetap utuh; browser hanya tidak menampilkan persentase). Periksa ulang di Vercel.

## Uji setelah deploy preview Vercel

```bash
BASE_URL=https://<preview>.vercel.app npm run test:live -- \
  https://www.instagram.com/reel/<kode>/ \
  https://www.tiktok.com/@<user>/video/<id>
```

Skrip ini melaporkan hasil apa adanya (tidak ada mock). Perbarui `lib/support.ts` hanya berdasarkan hasil nyata.
