# Pengujian

## Otomatis

```bash
npm run test       # Vitest: unit + integrasi route (fetch di-mock) + komponen
npm run test:py    # pytest: validasi URL, token, normalizer Instagram, service, handler HTTP
npm run check      # lint + typecheck + semua test + production build
```

Yang dicakup antara lain: validasi URL (termasuk input berbahaya), token HMAC lintas bahasa (vektor di `shared/token-vector.json` dibuat Python, diverifikasi TypeScript), allowlist CDN, redirect ke host terlarang, batas ukuran, Range, rate limit, ZIP (dibuka ulang dan diperiksa isinya), parsing TikTok (memastikan `downloadAddr` ber-watermark tidak pernah dipakai), dan render UI tanpa tombol palsu.

Remove BG: `tests/unit/removebg-config.test.ts` (ukuran keluaran, lencana HD yang jujur, nama file, pemeriksaan file, klasifikasi error, perapian mask, model terkunci ke satu revisi) dan `tests/components/remove-bg.test.tsx` (alur halaman dengan mesin di-mock: pilih/tempel foto, progres, batal, error, latar warna, unduh PNG/JPG). Mesin aslinya (canvas, worker, model AI) butuh browser sungguhan, jadi diuji manual — lihat bagian di bawah.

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

Catatan: header `Content-Length` saat ini tidak diteruskan oleh server Next.js lokal untuk respons streaming (unduhan tetap utuh; browser hanya tidak menampilkan persentase). Periksa ulang di Vercel.

## Uji nyata Remove BG (lokal, 14 Des 2026)

Dijalankan di browser berbasis Chromium 156 pada Mac Intel 4 inti (WebGPU dengan `shader-f16` tersedia), lewat server dev lokal. Angka waktu berlaku untuk mesin ini saja.

| Kasus | Hasil |
|---|---|
| Foto 3200×4000 px (12,8 MP) | ✅ PNG transparan 3200×4000 px, 5,1 MB, lencana "4K"; sudut = alpha 0, tengah = alpha 255 |
| Foto 1920×1080 px | ✅ PNG 1920×1080, lencana "Full HD" |
| Foto kecil 360×450 dan 512×512 px (JPG dan PNG) | ✅ ukuran keluaran sama dengan masukan, tanpa lencana HD |
| Foto 6000×7500 px (45 MP, di atas batas) | ✅ diperkecil ke 4472×5590 px (25,0 MP) dan halaman mengatakannya |
| Kebersihan mask (foto 12,8 MP) | ✅ 43,1 % piksel transparan penuh, 53,0 % solid penuh, 3,9 % tepi lembut |
| Latar warna (merah) → unduh JPG dan PNG | ✅ keduanya 3200×4000 px (JPG 0,68 MB, PNG 4,8 MB); piksel sudut = warna yang dipilih |
| Waktu, WebGPU | Pertama kali (unduh model 94 MB): 33 s. Foto pertama setelah halaman dibuka: ± 14–15 s. Foto berikutnya: ± 4 s |
| Waktu, WebAssembly (`?engine=cpu`) | Foto pertama setelah halaman dibuka: ± 25 s. Foto berikutnya: ± 12 s |
| WebGPU dibuat gagal (sengaja) | ✅ otomatis pindah ke WebAssembly, hasil keluar, halaman memberi tahu |
| File bukan foto / file gambar rusak | ✅ ditolak dengan pesan jelas; model tidak dijalankan |
| Batal saat proses, lalu coba lagi | ✅ kembali ke awal; percobaan berikutnya berhasil |
| Buka dari beranda (navigasi tanpa muat ulang) | ✅ |
| Build produksi (`next build` + `next start`) | ✅ foto 3200×4000 → PNG 3200×4000 lewat WebGPU; unduhan pertama di origin baru 27 s, foto berikutnya 4,5 s |
| Asal berkas saat berjalan (Cache API) | ✅ model dari `huggingface.co` pada revisi yang dikunci (93,9 MB); runtime dari `cdn.jsdelivr.net` (5,3 MB) |
| **Situs online** (`save-vid-six.vercel.app/remove-bg`, setelah deploy `3df86fc`) | ✅ foto 3200×4000 px → PNG transparan 3200×4000 px (4,9 MB) lewat WebGPU; 32 s termasuk unduhan model pertama; sudut alpha 0, tengah alpha 255; tanpa error di konsol |
| Pratinjau Vercel | ✅ build lolos, halaman `/remove-bg` dan tautan di beranda tersaji (dicek lewat `vercel curl`; pratinjau terkunci login, jadi mesin AI-nya tidak dijalankan di sana) |

Perbandingan model pada foto yang sama (512×512 kecuali potret):

| Foto | ORMBG | BiRefNet lite 512 (dipakai) |
|---|---|---|
| Potret orang | ✅ | ✅ |
| Elang | ✅ | ✅ |
| Zebra | ✅ | diproses (1920×1080), hasil tidak diperiksa visual |
| Burung hantu, bunga matahari | tidak diuji | ✅ |
| Gitar | ❌ setengah tembus pandang | ✅ |
| Bola sepak | tidak diuji | ⚠️ tepi rapi, tetapi dua panel putih ikut terhapus |

**Belum diuji:** ponsel sungguhan (Android/iPhone), Safari dan Firefox, perangkat dengan memori kecil, koneksi lambat, foto HEIC, dan foto dengan tanda rotasi kamera. Foto uji beresolusi besar di sini adalah hasil pembesaran foto kecil (tidak ada foto kamera 12 MP asli di mesin uji), jadi ketajaman tepi pada foto HD asli hanya diukur (lebar tepi lembut ± 14–20 px pada lebar 3200 px), belum dinilai secara visual.

## Uji setelah deploy preview Vercel

```bash
BASE_URL=https://<preview>.vercel.app npm run test:live -- \
  https://www.instagram.com/reel/<kode>/ \
  https://www.tiktok.com/@<user>/video/<id>
```

Skrip ini melaporkan hasil apa adanya (tidak ada mock). Perbarui `lib/support.ts` hanya berdasarkan hasil nyata.
