# Pengujian

## Otomatis

```bash
npm run test       # Vitest: unit + integrasi route (fetch di-mock) + komponen
npm run test:py    # pytest: validasi URL, token, normalizer Instagram, service, handler HTTP
npm run check      # lint + typecheck + semua test + production build
```

Yang dicakup antara lain: validasi URL (termasuk input berbahaya), token HMAC lintas bahasa (vektor di `shared/token-vector.json` dibuat Python, diverifikasi TypeScript), allowlist CDN, redirect ke host terlarang, batas ukuran, Range, rate limit, ZIP (dibuka ulang dan diperiksa isinya), parsing TikTok (memastikan `downloadAddr` ber-watermark tidak pernah dipakai), dan render UI tanpa tombol palsu.

Remove BG: `tests/unit/removebg-config.test.ts` (ukuran keluaran: ukuran asli selalu dicoba lebih dulu tanpa batas dari kami, lalu langkah turun untuk perangkat yang tidak sanggup; lencana HD yang jujur, nama file, pemeriksaan file termasuk batas 50 MB, klasifikasi error, perapian mask, model terkunci ke satu revisi), `tests/unit/removebg-refine.test.ts` (penajaman tepi: rata-rata jendela, garis luar yang lembut dan meleset pindah ke tepi asli foto, tiap putaran makin dekat, foto tanpa tepi → mask tidak diubah, tekstur acak tidak jadi lubang, tepi miring, butiran tidak meninggalkan piksel nyasar, salinan detail lebih besar dari salinan kerja) dan `tests/components/remove-bg.test.tsx` (alur halaman dengan mesin di-mock: pilih/tempel foto, progres, batal, error, latar warna, unduh PNG/JPG — termasuk JPG berlatar putih saat latar transparan). Mesin aslinya (canvas, worker, model AI) butuh browser sungguhan, jadi diuji manual — lihat bagian di bawah.

Separate Elements: `tests/unit/separate-analyze.test.ts` (hitungannya, pada larik piksel biasa: latar polos atau bukan, kepadatan tiap piksel, pembagian menjadi elemen dalam urutan membaca, pengelompokan, serpihan dan bintik JPG, daerah yang dilingkupi elemen, garis luar yang digambar ulang pada ukuran penuh tanpa sisa warna latar, isian halus yang membawa gradasi melewati lubang, tambalan dengan butiran latar, rencana kotak gambar ulang), `tests/unit/separate-png.test.ts` (PNG yang ditulis sendiri terbaca kembali piksel demi piksel, termasuk warna piksel pucat), `tests/unit/separate-config.test.ts` (nama file yang aman, pengaturan, model kedua terkunci ke satu revisi, dan `isBlownOut`: hasil gambar ulang yang rusak ditolak, sedangkan pola hitam-putih dan kilau terang diterima) dan `tests/components/separate-elements.test.tsx` (alur halaman dengan mesin di-mock: pilih/tempel gambar, progres kedua model, batal, error, bagi ulang, *See-through* / *Filled*, *By colour* / *By AI* termasuk batal dan gagal tanpa kehilangan hasil, unduh PNG/JPG/ZIP, gambar yang sudah transparan, tidak ada elemen). Mesin aslinya butuh browser sungguhan — lihat "Uji nyata Separate Elements" di bawah.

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
| Foto 6000×7500 px (45 MP, di atas batas saat itu) | ✅ diperkecil ke 4472×5590 px (25,0 MP) dan halaman mengatakannya. *Aturan lama: batas 25 MP sudah dilepas, lihat "Uji tanpa batas ukuran hasil" di bawah* |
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

## Uji nyata penajaman tepi Remove BG (lokal, 14 Des 2026)

Mesin dan browser sama seperti di atas, mesin WebGPU kecuali disebut lain. "Sebelum" = mask 512 px direntangkan apa adanya; "sesudah" = tepi digambar ulang (`refine.ts`), pengaturan akhir: 3 putaran, salinan kerja 1024 px, salinan detail 2560 px.

**Foto buatan dengan tepi yang diketahui pasti** (bentuk orang digambar vektor di atas latar mirip foto, jadi tepi benarnya ada untuk dibandingkan):

| Foto | Ukuran | Sebelum → sesudah |
|---|---|---|
| Latar terang, butiran ringan | 3000×4000 (12 MP) | galat di pita tepi 6,4 % → 2,6 %; lebar pita kabur 11,0× → 3,7× lebar tepi asli; piksel di sisi yang salah 0,43 % → 0,21 %; kabut di luar subjek 0,028 % → 0,003 % |
| Latar gelap (rambut gelap di latar gelap) | 3000×4000 | galat 8,1 % → 4,3 %; pita kabur 11,5× → 4,7×; sisi salah 0,62 % → 0,37 % |
| Butiran kuat | 3000×4000 | galat 6,8 % → 3,0 %; pita kabur 11,5× → 3,9×; sisi salah 0,50 % → 0,27 % |
| Tanpa butiran | 4320×5760 (24,9 MP) | galat 8,7 % → 3,0 %; pita kabur 14,4× → 4,2×; sisi salah 0,38 % → 0,13 % |

Bagian dalam subjek tidak ikut terkikis: kehilangan di dalam subjek 0,157 % → 0,165 % (terang), 0,249 % → 0,251 % (gelap), 0,258 % → 0,257 % (butiran kuat).

**Foto asli beresolusi tinggi** (foto contoh publik, dimuat langsung di halaman uji, tidak disimpan). Tidak ada tepi benar untuk dibandingkan, jadi yang diukur adalah bagian piksel setengah tembus pandang, lalu potongan tepinya dilihat berdampingan:

| Foto | Ukuran | Piksel setengah tembus, sebelum → sesudah | Yang terlihat |
|---|---|---|---|
| Potret, rambut ikal | 2848×4272 (12,2 MP) | 5,23 % → 1,77 % | ✅ kabut di sekitar rambut hilang; lingkaran ikal yang tadinya setengah tembus kini terpotong rapi |
| Orang dari belakang, syal rajut | 5000×3333 (16,7 MP) | 0,64 % → 0,33 % | ✅ helai rambut dan serat syal tajam |
| Anjing hitam | 3500×2095 (7,3 MP) | 1,15 % → 1,06 % | ✅ bulu dan kumis lebih jelas |
| Anjing berselimut (rumbai kain buram) | 4951×3301 (16,3 MP) | 0,80 % → 0,78 % | ✅ hampir sama, sedikit lebih rapi |
| Potret yang sama, diperkecil | 512×768 · 720×1080 · 1024×1536 · 1400×2100 | 5,5 → 1,8 · 5,6 → 1,9 · 5,4 → 1,8 · 5,2 → 1,8 % | ✅ manfaatnya sama di ukuran kecil dan sedang |
| Foto kecil (gitar, bunga matahari, burung hantu, elang, zebra) | 512×512 | 0,60 → 0,42 · 0,61 → 0,43 · 0,36 → 0,30 · 0,57 → 0,61 · 1,00 → 0,97 % | ✅ nyaris sama, sedikit lebih tegas |
| Bola sepak | 512×512 | 1,09 → 1,08 % | ⚠️ garis gelap di tepi satu panel memudar (± 70 piksel); dua panel yang terhapus model tetap terhapus |
| Potret kecil | 360×450 | 2,17 → 1,17 % | ⚠️ tepi lebih rapi, tetapi helai rambut lepas yang tipis di samping wajah ikut terpotong |

Piksel nyasar di tepi (piksel yang berbeda jauh dari keempat tetangganya): 0 di semua foto di atas.

| Kasus lain | Hasil |
|---|---|
| Waktu | Waktu total per foto tidak bertambah secara terukur (± 3,5–3,9 s untuk 7–25 MP, sebelum maupun sesudah). Hitungan penajamannya sendiri, diukur terpisah: aturan ± 0,5–1,1 s, menggambar tepi ± 0,1 s |
| Foto 8200×5466 px (45 MP) | ✅ diperkecil ke 6124×4082 px (25,0 MP), tepi tajam, halaman mengatakan "Scaled down to fit." *Aturan lama: sekarang keluar utuh, lihat bagian berikut* |
| Penajaman dibuat gagal (sengaja) | ✅ hasil tetap keluar dengan mask biasa, tanpa pesan error (`data-edges="plain"`) |
| Batal saat proses, lalu coba lagi | ✅ |
| WebAssembly (`?engine=cpu`) | ✅ tepi tajam; foto pertama setelah halaman dibuka 19,9 s |
| Build produksi (`next build` + `next start`) | ✅ foto 2848×4272 → PNG 2848×4272 dengan tepi tajam (1,77 % piksel setengah tembus, sama seperti di server dev); foto berikutnya 4,0 s (12,2 MP) dan 4,4 s (16,7 MP); teks server dan browser cocok, tanpa error di konsol. Catatan: foto pertama sempat 103 s selama tab uji lain yang juga memuat model masih terbuka di mesin yang sama; setelah tab itu ditutup, normal |
| Batas file 50 MB | ✅ halaman menulis "up to 50 MB"; batasnya sendiri diuji otomatis (file 50 MB diterima, lebih dari itu ditolak dengan pesan), bukan dengan file 50 MB sungguhan |
| **Situs online** (`save-vid-six.vercel.app/remove-bg`, setelah deploy `dd8c76e`) | ✅ foto asli 5000×3333 px (16,7 MP) → PNG transparan 5000×3333 px (6,4 MB) lewat WebGPU, tepi tajam (`data-edges="sharp"`, 0,33 % piksel setengah tembus — sama dengan hasil lokal); 14,0 s untuk foto pertama; sudut alpha 0, subjek alpha 255; halaman menulis "up to 50 MB"; tanpa error di konsol |
| Pratinjau Vercel | ✅ build lolos, `/remove-bg` dan beranda menyajikan teks baru (dicek lewat `vercel curl`) |
| Pengaturan yang dicoba dan tidak dipakai | 1–2 putaran (kurang tajam), jendela lebih lebar (bagian dalam subjek mulai terkikis), menggambar tepi di ukuran penuh (berbintik di foto berbutir), pemotongan yang condong ke subjek (kabut bertambah) |

**Belum diuji:** ponsel sungguhan (Android/iPhone), Safari dan Firefox, perangkat bermemori kecil. Foto asli yang dipakai hanya empat (orang dan hewan) dan sudah dikompres ulang oleh layanan penyedianya; foto produk di latar putih, kaca, dan benda tembus pandang belum dicoba.

## Uji tanpa batas ukuran hasil (lokal, 14 Des 2026)

Batas hasil 25 MP dilepas atas permintaan pemilik. Mesin sekarang selalu mencoba ukuran asli foto, dan hanya turun ke ukuran lebih kecil bila perangkat gagal membuatnya. Diuji pada build produksi (`next build` + `next start`), Chromium 156, Mac Intel 4 inti, WebGPU. Foto ujinya adalah satu foto asli 5000×3333 px yang diperbesar di browser lalu disimpan sebagai JPG, jadi yang diuji adalah **jumlah piksel**, bukan detail kamera 100 MP sungguhan (file ujinya pun kecil: 3–10 MB).

| Foto masuk | Hasil | PNG | Waktu total |
|---|---|---|---|
| 8200×5466 px (44,8 MP) | ✅ 8200×5466 px, "Same size as your photo.", tepi tajam | 15,0 MB | 31,7 s (termasuk memuat model, foto pertama) |
| 12000×8000 px (96 MP) | ✅ 12000×8000 px, tepi tajam | 27,4 MB | 18,4 s |
| 15000×10000 px (150 MP) | ✅ 15000×10000 px, tepi tajam | 37,8 MB | 21,3 s |
| 19000×12667 px (240,7 MP) | ✅ 19000×12667 px, tepi tajam | 54,6 MB | 26,6 s |
| 512×768 px dan 2848×4272 px (sesudahnya) | ✅ ukuran sama dengan foto, tepi tajam | — | 3,9 s dan 3,7 s (hitungan model) |

Waktu total diukur dari foto dipilih sampai hasil tampil; untuk foto raksasa sebagian besar waktunya dipakai menulis PNG. Tanpa error di konsol.

| Kasus lain | Hasil |
|---|---|
| Ekspor latar merah → JPG pada 150 MP | ✅ JPG 15000×10000 px (5,6 MB) dalam 10,8 s. Unduhannya dicegat di halaman uji, tidak disimpan ke disk |
| Perangkat yang menolak kanvas di atas 16,7 MP (disimulasikan dengan membuat `getContext` gagal), foto 8200×5466 | ✅ dua ukuran ditolak (8200×5466, 7094×4729), hasil keluar 5016×3344 px (16,8 MP) dengan tepi tajam; halaman menulis "Scaled down to fit." dan "This device could not make a picture that large, so the result is smaller." |
| Perangkat yang gagal menulis PNG di atas 20 MP (disimulasikan dengan membuat `toBlob` gagal), foto yang sama | ✅ hasil yang sama, 5016×3344 px, tanpa pesan error |
| Urutan ukuran yang dicoba (`outputSizes`) | ✅ diuji otomatis: ukuran asli selalu pertama (sampai 300 MP), lalu makin kecil, tidak pernah ukuran yang sama dua kali |
| **Situs online** (`save-vid-six.vercel.app/remove-bg`, setelah deploy `6c81543`) | ✅ foto 8200×5466 px (44,8 MP, di atas batas lama) → PNG transparan 8200×5466 px (15,0 MB), "Same size as your photo.", tepi tajam, WebGPU; 19,1 s dari foto dipilih sampai hasil tampil. Pratinjau Vercel sebelumnya: build lolos dan halaman menyajikan teks baru (`vercel curl`) |

**Belum diuji, dan ini risiko nyata dari melepas batas:** ponsel sungguhan dan perangkat bermemori kecil. Jalur cadangan hanya bekerja bila browser *melaporkan* kegagalan. Bila ponsel kehabisan memori di tengah proses, browser bisa menutup atau memuat ulang tab begitu saja — itu tidak bisa ditangkap dari dalam halaman, dan dua simulasi di atas tidak menirunya. Foto di atas ± 268 MP (batas kanvas Chromium) tidak bisa dibuat di browser untuk diuji; menurut hitungan `outputSizes` foto seperti itu turun ke ± 268 MP. Foto kamera 50–200 MP sungguhan (file 20–50 MB) juga belum dicoba.

## Uji unduhan JPG Remove BG (lokal, 14 Des 2026)

Sebelumnya tombol "Download JPG" hanya muncul setelah warna latar dipilih. Sekarang PNG dan JPG selalu ditawarkan. JPG tidak bisa transparan, jadi dengan latar transparan JPG disimpan berlatar putih, dan halaman mengatakannya. Diuji pada build produksi, Chromium 156, foto asli 2848×4272 px. Unduhannya dicegat di halaman uji dan diperiksa isinya, tidak disimpan ke disk.

| Kasus | Hasil |
|---|---|
| Latar transparan → tombol yang tampil | ✅ "Download PNG" dan "Download JPG"; keterangan: "JPG can't be transparent, so it is saved on white; pick a colour above for another one." |
| Latar transparan → Download JPG | ✅ `image/jpeg`, 2848×4272 px, 0,60 MB, nama `…-no-bg.jpg`; kedua sudut atas putih murni (255, 255, 255), subjek utuh; pilihan latar tetap "Transparent" |
| Latar transparan → Download PNG | ✅ tetap PNG transparan (RGBA) 2848×4272 px, 6,2 MB |
| Latar merah → Download JPG | ✅ 2848×4272 px, 0,56 MB, sudut = merah yang dipilih (214, 0, 28) |
| Kembali ke transparan | ✅ kedua tombol tetap ada, PNG kembali berupa tautan langsung |
| Waktu membuat JPG 12 MP | 1,2 s saat halaman sedang diam; 6,5–7,1 s saat diukur tepat setelah proses lain di halaman uji |
| JPG gagal dibuat | ✅ diuji otomatis: pesan "That file couldn't be made on this device", PNG transparan tetap bisa diunduh |
| **Situs online** (`save-vid-six.vercel.app/remove-bg`, setelah deploy `91283e2`) | ✅ kedua tombol tampil dengan keterangannya; latar transparan → Download JPG memberi `image/jpeg` 2848×4272 px (0,60 MB) berlatar putih murni dalam 0,5 s; tautan PNG transparan tetap ada; tanpa error di konsol. Pratinjau Vercel sebelumnya: build lolos, halaman menyajikan FAQ baru (`vercel curl`) |

**Belum diuji:** ponsel sungguhan, Safari dan Firefox.

## Uji nyata Separate Elements (lokal, 16 Des 2026)

Dijalankan di browser berbasis Chromium 156 pada Mac Intel 4 inti (WebGPU tersedia, grafis Intel), lewat server dev lokal kecuali disebut lain. Angka waktu berlaku untuk mesin ini saja. **Gambar ujinya buatan**: digambar di halaman uji dengan kanvas (bentuk, huruf, gradasi, tekstur), supaya latar yang benar diketahui pasti dan bisa dibandingkan piksel demi piksel. Satu-satunya foto asli adalah foto contoh 512×512 px bawaan macOS (burung hantu). Unduhan dicegat di halaman uji dan diperiksa isinya, tidak disimpan ke disk.

**Latar polos** (lembar "stiker": lingkaran, kotak, cincin, bintang, tulisan "Hi", wajah bergaris luar, segitiga bergradasi, tulisan kecil, dua bentuk bertumpuk, satu bintik 3 px):

| Kasus | Hasil |
|---|---|
| PNG 2000×1400 px, latar putih | ✅ 11 elemen dalam 2,9 s, tanpa AI dan tanpa unduhan; bintik 3 px tidak masuk daftar dan halaman mengatakannya; dua bentuk bertumpuk keluar sebagai satu elemen (sesuai aturan) |
| Garis luar elemen | ✅ sudut alpha 0, tengah alpha 255 dengan warna persis aslinya; piksel tepi setengah padat hanya 0,2–1,3 % dan warnanya rata-rata 9 tingkat dari warna elemen (kalau putih latar tertinggal, selisihnya di atas 100) |
| Latar yang tersisa, latar putih | ✅ 2000×1400 px, **semua piksel putih murni** (selisih terbesar 0) |
| JPG 4000×2800 px (11,2 MP, di atas salinan telaah 2560 px), latar bergradasi | ✅ 11 elemen dalam 5,6 s; latar 4000×2800 px, selisih dari gradasi aslinya rata-rata 0,9 dan paling besar 5 tingkat (dari 255), tidak ada piksel di atas 8 |
| Garis luar pada JPG itu | ⚠️ tidak ada piksel padat yang warnanya meleset, tetapi ± 10 % piksel tepi setengah padat warnanya meleset lebih dari 40 tingkat (riak JPG, dan garis luar direntangkan dari salinan telaah) |
| *Every piece* / *Balanced* / *Groups* | ✅ 17 / 11 / 9 elemen; pada *Groups* "Hi" menjadi satu elemen. Pada *Balanced* titik huruf "i" setinggi 300 px keluar terpisah dari batangnya (jaraknya lebih besar dari 0,8 % sisi gambar); tulisan kecil "sticker" tetap satu elemen |
| *See-through* → *Filled* | ✅ 0,6 s; bagian dalam wajah bergaris luar berubah dari tembus pandang menjadi putih padat, jumlah elemen tetap |
| PNG yang sudah transparan, 1600×1120 px | ✅ 11 elemen dalam 0,3 s lewat transparansinya sendiri; tidak ada bagian latar, dan ZIP hanya berisi elemen |
| Unduh JPG (elemen dan latar) | ✅ `image/jpeg`, ukuran sama, sudut putih murni, nama `…-element-01.jpg` / `…-background.jpg` |
| Unduh semua (ZIP), sebagai PNG lalu JPG | ✅ berisi semua elemen bernomor urut ditambah latar, dengan akhiran yang dipilih |

**Foto dan latar bertekstur:**

| Kasus | Hasil |
|---|---|
| Foto asli 512×512 px (burung hantu) | ✅ lewat model AI (WebGPU): 1 elemen, latar terisi halus; 23,6 s termasuk memuat model |
| Tekstur buatan mirip serat kayu 1600×1200 px dengan tiga bentuk di atasnya | ✅ dikenali bukan latar polos; model menemukan 3 elemen; kedua kotak latar digambar ulang model kedua |
| **Model kedua lewat WebGPU di mesin ini** | ❌ → ✅ lubang keluar putih berbintik ungu (nilai rata-rata di dalam lubang 249 dari 255), tanpa galat. Lewat WebAssembly (`?engine=cpu`) hasilnya benar (rata-rata 147, sekeliling 136). Sekarang hasil seperti itu dikenali (`isBlownOut`), kotaknya diulang lewat WebAssembly, dan halaman menulis "Fast mode didn't work on this device — switching to the compatible mode." |
| Urutan warna model kedua | Merah-hijau-biru: rata-rata warna di lubang besar (175, 155, 123) dan (177, 155, 123) padahal aslinya (180, 140, 90), jadi keabu-abuan. Biru-hijau-merah (urutan OpenCV, dipakai sekarang): (182, 149, 100) dan (173, 144, 101). Lubang kecil: (183, 143, 91) terhadap (181, 141, 91). Daerah yang tidak disentuh: selisih rata-rata 2,5 (kompresi JPG gambar uji) |
| Mutu latar yang digambar ulang | ⚠️ garis tekstur diteruskan melewati lubang, tetapi di lubang besar bagian tengahnya lebih pucat dan lebih lembut daripada sekelilingnya (selisih rata-rata per piksel 13–18 tingkat; butiran acak gambar uji tidak bisa ditiru persis). Halaman memperingatkannya |
| Waktu, tekstur itu | Model pertama 4,5–21 s. Gambar ulang 2 kotak lewat WebAssembly: ± 61 s termasuk memuat model. Dengan percobaan WebGPU yang gagal lebih dulu: ± 101 s, total 116 s dari gambar dipilih sampai hasil tampil. Kunjungan pertama juga mengunduh 88 MB |
| *By colour* → *By AI* pada gambar berlatar putih | ✅ progres tampil di tempat, hasil lama tetap terlihat dan tombol lain mati sampai selesai (16 s); 2 elemen yang sama, ukurannya berbeda paling banyak 2 px. Kembali ke *By colour*: 1,0 s (sudah ditelaah) |
| Batal di tengah *By AI* | ✅ hasil *By colour* tetap utuh dan tetap terpilih |
| Lebar ponsel 320 px (beranda, Remove BG, Separate) | ✅ menu atas muat tanpa geser ke samping; logo tanpa tulisan, dua tombol di beranda, satu di halaman lain |
| Remove BG setelah worker dipakai bersama | ✅ foto 512×512 → PNG 512×512, tepi tajam (`data-edges="sharp"`), 16 s termasuk memuat model |
| Build produksi (`next build` + `next start`), dibuka lewat tautan di beranda | ✅ lembar latar putih 2000×1400 px: 7 elemen dalam 2,4 s, latar putih murni di semua piksel, elemen pertama 348×348 px dengan sudut alpha 0. Tekstur 1600×1200 px: 3 elemen, latar digambar ulang (`fill=ai`), peralihan otomatis dari WebGPU ke WebAssembly terjadi juga di sini, warna lubang sama persis dengan hasil server dev; 126 s termasuk mengunduh kedua model di alamat baru. Tanpa error di konsol |
| Pratinjau Vercel | ✅ build lolos; `/separate-elements`, beranda dan `/remove-bg` menyajikan halaman dan tautan baru (dicek lewat `vercel curl`; pratinjau terkunci login, jadi mesinnya tidak dijalankan di sana) |
| **Situs online** (`save-vid-six.vercel.app/separate-elements`, setelah deploy `6d218d3`) | ✅ lembar latar putih 2000×1400 px: 7 elemen dalam 2,5 s tanpa AI, latar putih murni di semua piksel, pilihan *By colour* / *By AI* tampil, *Groups* menjadikannya 5 elemen. Tekstur 1600×1200 px: 3 elemen, latar digambar ulang (`fill=ai`) dengan warna lubang yang sama persis dengan hasil lokal; WebGPU gagal dan halaman beralih sendiri ke WebAssembly; 133 s dari gambar dipilih sampai hasil tampil (termasuk mengunduh model kedua). Tanpa error di konsol |

**Belum diuji:** ponsel sungguhan (Android/iPhone), Safari dan Firefox, perangkat bermemori kecil. Model kedua lewat WebGPU belum pernah terlihat memberi hasil benar di mesin mana pun: di satu-satunya mesin uji ia gagal dan jalur cadangannya yang bekerja. Foto asli dengan beberapa benda (meja, produk) belum dicoba — hanya satu foto asli berisi satu subjek; mutu gambar ulang latar pada foto sungguhan belum dinilai. Gambar dengan lebih dari 80 elemen, gambar di atas 11 MP, dan batas file 50 MB (diuji otomatis saja) juga belum.

## Uji setelah deploy preview Vercel

```bash
BASE_URL=https://<preview>.vercel.app npm run test:live -- \
  https://www.instagram.com/reel/<kode>/ \
  https://www.tiktok.com/@<user>/video/<id>
```

Skrip ini melaporkan hasil apa adanya (tidak ada mock). Perbarui `lib/support.ts` hanya berdasarkan hasil nyata.
