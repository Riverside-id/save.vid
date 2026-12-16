# Arsitektur & Hasil Investigasi

Dokumen ini mencatat **keputusan arsitektur Social Saver dan alasannya**, berdasarkan pengujian nyata (mulai 23 Nov 2026; tiap bagian menyebut tanggal ujinya sendiri bila berbeda).

## Ringkasan

```
Browser ──POST /api/resolve──▶ Vercel Python Function (api/resolve.py, yt-dlp)   ← Instagram
        ──POST /api/tiktok───▶ Next.js Route Handler (Node)                      ← TikTok
        ◀── JSON: metadata + token media bertanda tangan (HMAC, kedaluwarsa)

Browser ──GET /api/media?t=…──▶ Next.js Route Handler (Node) ──stream──▶ CDN platform
        ──POST /api/zip───────▶ Next.js Route Handler (Node) ──stream ZIP──▶ CDN platform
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

- `GET /api/audio?t=<token video>&f=mp3|m4a` memakai jalur media yang sama (`openMedia`: token HMAC, allowlist, sesi TikTok, batas ukuran), jadi berlaku untuk Instagram, TikTok, dan Pinterest.
- ffmpeg dari paket `ffmpeg-static` (`serverExternalPackages` + `outputFileTracingIncludes` agar binary ikut ter-deploy).
- Video ditulis ke folder sementara privat (agar MP4 dengan indeks di akhir tetap bisa dibaca), dikonversi, dibaca, lalu folder **langsung dihapus**.
- MP3: LAME VBR `-q:a 2` (± 190 kbps). M4A: trek AAC asli disalin tanpa encode ulang (fallback encode AAC bila codec tidak bisa disalin).
- Video tanpa trek audio → `422 NO_AUDIO` dengan pesan jujur; UI tidak menampilkan tombol audio untuk video yang diketahui tanpa suara.

## Hapus latar foto (Remove BG) — sepenuhnya di browser

```
foto ──▶ salinan kecil 512×512 ──▶ Web Worker (model AI) ──▶ mask
foto + mask ──▶ tepi digambar ulang dari foto itu sendiri (refine.ts) ──▶ mask tajam
foto asli + mask tajam ──▶ canvas seukuran foto ──▶ PNG transparan, atau JPG berlatar putih (atau di atas warna pilihan → PNG/JPG)
```

- **Foto tidak pernah diunggah.** Tidak ada route server untuk fitur ini. Yang diambil dari internet hanya berkas model (Hugging Face, ± 94 MB) dan runtime ONNX (jsDelivr, ± 5 MB saat diunduh) — sekali saja, lalu disimpan cache browser (diperiksa lewat Cache API: bobot model diambil dari revisi yang dikunci).
- **Arti "HD" di sini:** model hanya menggambar *mask* dari salinan kecil; potongan akhirnya dibuat dari piksel foto asli pada resolusi aslinya (`lib/removebg/engine.ts`, komposisi `destination-in`). Foto 12 MP menghasilkan PNG 12 MP, foto 96 MP menghasilkan PNG 96 MP. Tidak ada batas ukuran dari kami (batas 25 MP dilepas 14 Des 2026 atas permintaan pemilik). Mesin selalu mencoba ukuran asli foto lebih dulu; hanya bila perangkat tidak sanggup membuat gambar sebesar itu (kanvas kosong, atau PNG gagal ditulis) ia turun ke ukuran berikutnya di `OUTPUT_STEPS` (tiap langkah separuh jumlah piksel) dan halaman mengatakannya. Foto kecil tetap kecil — tidak ada pembesaran palsu, dan lencana HD/Full HD/4K hanya muncul bila pikselnya memang ada.
- **Model:** `studioludens/birefnet-lite-512` (BiRefNet lite, lisensi MIT), bobot 16-bit, dikunci ke satu revisi (`MODEL.revision`). Dipilih setelah dibandingkan dengan ORMBG pada foto yang sama: ORMBG bagus untuk orang, tetapi benda (gitar) jadi setengah tembus pandang. RMBG-1.4/2.0 (non-komersial) dan konversi ISNet (AGPL) tidak dipakai karena lisensinya.
- **Dua mesin, satu berkas model:** WebGPU bila browser mendukung (perlu `shader-f16`), jika tidak WebAssembly. Bila WebGPU gagal atau mengembalikan mask kosong, worker otomatis mengulang di WebAssembly dan halaman memberi tahu.
- **Perapian mask** (`cleanMask`): sisa kabut latar dijadikan 0 dan subjek dijadikan 255 penuh; tepi lembut di antaranya dibiarkan.
- **Tepi tajam** (`lib/removebg/refine.ts`, berlaku untuk semua ukuran foto): mask 512 px yang direntangkan ke foto besar menghasilkan pita kabur selebar belasan piksel, sedikit meleset dari tepi asli. Pita itu digambar ulang dari fotonya sendiri:
  1. Pada salinan kerja (sisi terpanjang ≤ 1024 px) tiap jendela kecil mendapat aturan garis lurus "alpha = a·warna + b" yang paling cocok dengan mask di situ (*guided filter*, He dkk.).
  2. Tiap aturan diberi bobot sebesar bagian mask yang bisa dijelaskannya. Di tempat foto punya tepi jelas, aturan itu yang dipakai; di tempat tidak ada tepi (baju putih di depan tembok putih) mask model dipakai apa adanya — jadi tidak pernah mengarang tepi.
  3. Diulang tiga putaran; di antara putaran, garis luar dipertegas hanya di tempat foto mendukungnya, sehingga tiap putaran menariknya lebih dekat ke tepi asli.
  4. Aturan diterapkan ke salinan detail (sisi terpanjang ≤ 2560 px), lalu piksel nyasar akibat butiran foto dibuang (nilai tengah 3×3). Foto ukuran penuh dipotong dengan hasil itu. Menggambar tepi langsung di ukuran penuh sudah dicoba: sedikit lebih tajam di foto buatan, tetapi di foto asli yang berbutir tepinya jadi berbintik.
  
  Jauh dari tepi tidak ada hitungan (langsung 0 atau 255). Bila langkah ini gagal di suatu perangkat (mis. kehabisan memori), mesin kembali ke mask biasa dan hasil tetap keluar.
- **Canvas di ponsel:** ukuran canvas maksimum berbeda-beda dan kegagalannya diam-diam, jadi mesin menguji canvas dulu dan turun bertahap (25 → 16,7 → 8,3 → 4,2 → 2,1 MP) sampai ada yang benar-benar berfungsi.
- **Batas ukuran:** file sampai 50 MB (`MAX_FILE_MB`); dimensi foto dan ukuran hasil bebas. Yang membatasi hanya perangkatnya sendiri: browser desktop berbasis Chromium menolak kanvas di atas ± 268 MP, iPhone umumnya di atas ± 16,7 MP — di sana hasil turun bertahap dengan keterangan, bukan galat.
- **Risiko yang diketahui dari melepas batas:** jalur cadangan hanya menangkap kegagalan yang *dilaporkan* browser. Bila perangkat bermemori kecil kehabisan memori di tengah proses, browser bisa menutup atau memuat ulang tab tanpa memberi kesempatan turun ukuran. Ini belum diuji di ponsel sungguhan.
- **Batas yang diketahui:** model tetap melihat foto pada 512 px, jadi apa yang salah dikenali model (benda latar yang dianggap subjek, panel bola yang terhapus) tidak bisa diperbaiki oleh penajaman tepi. Helai rambut lepas yang sangat tipis bisa ikut terpotong — pada foto kecil terlihat sedikit lebih banyak daripada sebelum ada penajaman. Di tempat warna subjek dan latar hampir sama, tepi tetap selembut mask model. Pada foto di atas 2560 px tepi baru direntangkan dari salinan detail, jadi lebarnya beberapa piksel, bukan satu. WebAssembly berjalan satu thread (multi-thread butuh header COOP/COEP, belum dipasang).
- **Build:** paket `@huggingface/transformers` ikut membawa `onnxruntime-node`, yang saat install di Linux mengunduh biner CUDA ratusan MB. Fitur ini hanya berjalan di browser, jadi `vercel.json` memasang `ONNXRUNTIME_NODE_INSTALL=skip` — build lebih cepat dan tidak bergantung pada unduhan yang tidak dipakai.
- **Pihak ketiga:** `huggingface.co` dan `cdn.jsdelivr.net` melihat alamat IP pengunjung saat unduhan pertama (seperti CDN mana pun), tetapi tidak pernah menerima fotonya.

## Pisahkan elemen (Separate Elements) — sepenuhnya di browser

```
gambar ──▶ salinan telaah (sisi terpanjang ≤ 2560 px)
        ├─ sudah transparan?   transparansinya sendiri yang menentukan letak elemen
        ├─ latar polos?        dipotong berdasarkan warna: persis, tanpa AI (analyze.ts)
        └─ selain itu          model AI Remove BG menandai apa yang menonjol
elemen ──▶ tiap elemen dipotong dari piksel gambar asli, ukuran penuh ──▶ PNG transparan
lubang ──▶ isian halus bila sekitarnya polos, model AI kedua bila bertekstur
        ──▶ latar tanpa elemen, seukuran gambar ──▶ PNG
```

- **Gambar tidak pernah diunggah**, sama seperti Remove BG; tidak ada route server. Gambar berlatar polos tidak mengunduh apa pun. Foto mengunduh model Remove BG (± 94 MB); model kedua (± 88 MB) baru diunduh saat ada latar bertekstur yang harus digambar ulang.
- **Tiga cara menemukan elemen** (`lib/separate/engine.ts`, `analyse`), dipilih dari gambarnya:
  1. *Sudah transparan* (≥ 2 % piksel tembus pandang): transparansi gambar itu sendiri dipakai; tidak ada latar untuk dibersihkan.
  2. *Latar polos* (`studyBackground`: satu warna, gradasi lembut, atau kertas bersih, dinilai dari tepi gambar): setiap piksel yang tidak bisa dicapai dari tepi lewat warna latar adalah bagian elemen. Tanpa AI, tanpa unduhan.
  3. *Foto / latar ramai*: mask dari model Remove BG (`birefnet-lite-512`) dengan penajaman tepi yang sama (`refine.ts`).
  
  Latar yang tampak polos tetapi sebenarnya foto (meja, tembok: ada bayangan dan noda) dikenali `photoSigns` dan diberi cara 3. Di gambar berlatar polos pengunjung bisa memilih sendiri **By colour** atau **By AI**; pilihan itu hanya ditawarkan bila latarnya memang cukup polos untuk dipotong berdasarkan warna.
- **Apa itu satu elemen:** semua yang bersentuhan (`labelElements`). Tiga pilihan pengelompokan hanya mengubah jarak maksimum antar-potongan yang masih dianggap satu elemen: 0, 0,8 %, atau 2,5 % dari sisi terpanjang. Elemen diberi nomor dalam urutan membaca. Serpihan di bawah 0,02 % gambar tidak masuk daftar (tetapi tetap dibersihkan dari latar), dan paling banyak 80 elemen dipotong.
- **Arti "HD" di sini:** letak elemen dihitung di salinan telaah, tetapi setiap file dibuat dari piksel gambar aslinya pada resolusi aslinya; tidak ada yang diperkecil atau diperbesar. Pada gambar di atas 2560 px garis luarnya direntangkan dari salinan itu.
- **Garis luar bersih di latar polos** (`recut`, `unmix`): karena warna latar di balik tiap piksel diketahui, garis luar digambar ulang dari piksel asli pada ukuran penuh, dan warna latar dikeluarkan dari piksel tepi yang setengah padat (elemen = latar + (piksel − latar) ÷ kepadatan). Tanpa langkah ini potongan dari kertas putih membawa garis pucat di sekelilingnya. Riak kompresi JPG di sepanjang garis luar ikut dikupas.
- **Daerah yang dilingkupi elemen** (bagian dalam cincin atau huruf O) berwarna latar, dan gambar saja tidak bisa memastikan itu lubang atau isi (putih mata). Karena itu ada pilihan *See-through* / *Filled*, yang hanya muncul bila daerah seperti itu memang ada.
- **Latar yang tersisa:**
  - Latar polos: tempat bekas elemen (dilebarkan sedikit agar bayangan garis dan tepi JPG ikut) diisi dari warna di sekitarnya (`smoothFill`, pull–push), lalu butiran latar dikembalikan agar tambalan tidak tampak lebih rata dari sekelilingnya (`fillLayer`).
  - Foto: tiap lubang dinilai sendiri. Bila cincin di sekelilingnya polos (detail halus ≤ `textureFrom`), isian halus yang dipakai. Bila bertekstur, **LaMa** menggambarnya ulang: satu kotak 512×512 per lubang dengan ruang pandang di sekelilingnya, paling banyak 16 kotak lewat kartu grafis atau 4 lewat WebAssembly; sisanya digambar bersama di satu kotak seluruh gambar. Kotak hasil direntangkan kembali ke ukuran gambar, jadi bagian yang digambar ulang lebih lembut daripada foto di sekitarnya, dan model bisa mengarang detail. Halaman mengatakannya.
- **Model kedua:** `opencv/inpainting_lama` (LaMa, lisensi Apache 2.0), berkas ONNX `inpainting_lama_2025jan` yang diterbitkan OpenCV, 32-bit, dikunci ke satu revisi (`FILLER`). Berkas itu dibuat untuk OpenCV, jadi masukannya berurutan **biru-hijau-merah** dengan nilai 0–1 dan keluarannya 0–255. Dengan urutan merah-hijau-biru hasilnya tetap berupa gambar, tetapi warnanya bergeser ke abu-abu (terukur 16 Des 2026, lihat `docs/TESTING.md`).
- **Satu worker untuk dua fitur** (`lib/removebg/worker.ts`): tugas `run` (mask) dan `fill` (gambar ulang). Hanya satu model yang dimuat pada satu waktu, karena memori ponsel terbatas.
- **Kartu grafis yang salah hitung:** di Mac uji (grafis Intel) WebGPU menjalankan LaMa tanpa galat tetapi mengembalikan lubang putih berbintik ungu, sedangkan WebAssembly benar. Hasil seperti itu dikenali `isBlownOut` (hampir semua nilai di dalam lubang hitam atau putih murni, padahal sekelilingnya tidak) dan kotaknya diulang lewat WebAssembly; sisa halaman itu langsung memakai WebAssembly. Pemeriksaan ini hanya menangkap kegagalan sejelas itu, bukan warna yang sedikit meleset.
- **Menulis PNG sendiri** (`lib/separate/png.ts`): banyak file kecil ditulis berurutan, dan `canvas.toBlob` menunggu jeda halaman untuk tiap file. Kanvas juga menyimpan warna yang sudah dikalikan transparansinya, sehingga warna piksel tepi yang pucat ikut dibulatkan. Karena itu PNG ditulis langsung dari piksel (filter baris biasa, dipadatkan `CompressionStream` milik browser); kanvas tetap menjadi jalur cadangan untuk elemen di atas 6 MP, latar di atas 16 MP, dan browser lama.
- **Membagi ulang itu cepat:** hasil telaah disimpan per gambar selama halaman terbuka, jadi mengganti pengelompokan atau *See-through* / *Filled* hanya memotong ulang elemennya. Berpindah antara *By colour* dan *By AI* mengulang bagian yang lambat sekali, lalu keduanya tersimpan.
- **Batas yang diketahui:** benda yang bersentuhan atau bertumpuk keluar sebagai satu elemen. Bagian elemen yang warnanya sama dengan latar di tepi luarnya ikut terpotong (cangkir putih di kertas putih). Bayangan lembut dan pendar tidak dipisahkan dari elemennya. Di foto, model hanya menandai apa yang menonjol, bukan setiap benda; yang tidak dianggap subjek tetap di latar, dan bayangan elemen yang dibuang tetap ada. Lewat WebAssembly tiap kotak gambar ulang makan waktu sekitar setengah menit di Mac uji. Belum diuji di ponsel.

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
