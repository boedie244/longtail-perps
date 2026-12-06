# longtail-perps

Scanner dan monitor paper perps (unified): cari token perps yang menarik → monitor funding → paper perps. Tanpa uang sungguhan.

## Setup

1. Salin `.env.example` menjadi `.env`, lalu isi `COINGECKO_API_KEY` dengan kunci CoinGecko Anda sendiri.
2. Jalankan `npm run check` untuk memverifikasi file JavaScript.

Kunci API CoinGecko dibaca dari `.env` hanya oleh `env.mjs` (tidak pernah dicetak). Kunci ini kunci Pro — host yang dipakai `pro-api.coingecko.com` dengan header `x-cg-pro-api-key` (dicek 2026-12-05). Semua modul yang memanggil CoinGecko — scanner, ledger, dan monitor/paper/basis yang dibangun nanti — WAJIB memakai `env.mjs`.

> `.env` tidak pernah di-commit (lihat `.gitignore`). Jangan pernah menempel kunci API di file lain, di chat, atau di commit.

## How CoinGecko API is used

CoinGecko API adalah sumber data utama produk ini: harga, funding rate, basis, dan open interest (OI) perps dari berbagai venue, termasuk Derivatives API CoinGecko untuk data perps.

Data by CoinGecko API.

## How Solana is used

Produk membaca spot SOL on-chain dari pool Orca SOL/USDC lewat endpoint onchain CoinGecko, hanya untuk panel selisih harga (membandingkan harga spot on-chain dengan harga perps). Data ini TIDAK masuk ke skor, TIDAK memakai RPC Solana, TIDAK ada wallet, dan TIDAK ada signing.

## Pembeda

Produk perps unified: scanner mencari token perps yang menarik → monitor funding → paper perps (simulasi dengan saldo virtual, tanpa uang sungguhan).

Produk ini masih tahap paper trading (uji coba): semua posisi memakai uang virtual 10.000 USDC, belum ada uang beneran, dan tidak ada order yang dikirim ke exchange mana pun. Trading dengan uang beneran butuh API key dari exchange, yang produk ini tidak punya.

### Auto-trading paper

Auto-trading membuka posisi paper secara otomatis dari hasil scanner terbaru: pasangan harus lolos gate (skor total >= 40 DAN |funding %/hari| >= 0,05) dan aturan arah C memberi LONG atau SHORT. Margin 50 USDC per posisi, leverage 2x, maks 3 posisi terbuka barengan, dan posisi ditutup otomatis setelah 24 jam. Semua tetap uang virtual; tidak ada order ke exchange.

Catatan jujur: aturan arah C belum pernah menyala di data live sejauh ini (semua pasangan lolos masih "tidak entry"), jadi belum ada posisi otomatis yang terbuka. Fitur ini jalan saat sinyal arah muncul.

## Desain final

- Skor 0–100 = rata-rata 3 sub-skor:
  - Funding: |funding %/hari| / 0,45
  - Basis: |basis %| / 0,5
  - Basis dihitung dari price dan index ticker yang sama: basis_pct = (price - index) / index * 100. Field `basis` mentah CoinGecko TIDAK dipakai untuk skor - field itu terbukti tidak sama dengan index - price (contoh: DOGE-USD Hyperliquid basis_pct -1207% pada run 2026-12-05). Field mentah disimpan sebagai `basis_mentah` dan diberi flag `basis_mencurigakan` bila menyimpang > 1 poin persen dari hitungan price/index.
  - ΔOI: |ΔOI 24j %| / 25
- Lolos bila skor >= 40 DAN |funding %/hari| >= 0,05.
- Ambang alert: Waspada ±0,15%/hari; Ekstrem ±0,45%/hari.
- Leverage: maks 3x, default 2x.
- Saldo virtual: 10.000 USDC.
- Underlying (11): SOL, ZEC, HYPE, XRP, AVAX, BNB, NEAR, DOGE, LINK, SUI, BCH.
- Polling: 1 jam.

## Yang tidak dibuat

- Tanpa RSI/MACD.
- Tanpa saran beli/jual.
- Tanpa klaim profit.
- Tanpa backtest karangan.
- Tanpa perps token baru.

## Apa arti "long tail" di produk ini

Perps hanya ada di aset yang mapan, jadi "long tail" di sini bukan token kecil yang belum punya perps. "Long tail" di sini = luasnya pasangan venue-aset yang dipantau, ditambah kejadian ekstrem funding/basis yang langka (ekor panjang dari distribusi kejadian).

## Langkah 6 — Halaman (index.html)

Halaman statis `index.html` (tanpa framework) menampilkan satu alur scan -> monitor -> execute (paper), plus panel basis onchain SOL dan decision log. Semua angka dibaca dari file hasil run di folder yang sama (fetch relatif); tidak ada backend dan tidak ada uang asli.

Cara menjalankan:

1. Dari folder repo, jalankan server statis di port 8000 dengan root folder `public/` (folder ini hanya berisi `index.html` + symlink ke file data, supaya `.env` tidak ikut tersaji):
   python3 -m http.server 8000 --directory public
2. Buka http://localhost:8000/ (atau alamat forwarded Codespace).
3. Di Codespace, port 8000 diteruskan otomatis; atur visibilitasnya ke Public lewat panel Ports (atau tombol "Tetapkan sebagai publik" pada notifikasi) supaya halaman bisa dibuka lewat URL publik.

File yang dibaca halaman: scanned-pairs.json, ledger-snapshots.jsonl, decisions.jsonl, alert-log.json, monitor-state.json, basis-onchain.json, paper-positions.json, paper-trades.jsonl.

Penanganan gagal muat: tiap file dimuat terpisah - satu gagal tidak memblokir panel lain; kegagalan dikumpulkan dan ditampilkan di #status-muat ("Gagal memuat: ..."); panel yang datanya gagal menampilkan pesannya sendiri (decision log membedakan file kosong vs gagal muat; gagal muat alert-log.json tampil sebagai kotak merah, bukan kosong diam-diam).

Catatan keamanan: server hanya menyajikan folder `public/`; file `.env` (kunci API) TIDAK ada di folder itu dan tidak bisa diakses lewat server (HTTP 404).

## Opsi 4 — Spread sebagai konteks alert (bukan skor, bukan alert baru)

Spread SOL (selisih harga perps vs harga spot SOL di DEX) dipakai HANYA sebagai konteks di dalam alert funding, bukan sebagai skor dan bukan sebagai jenis alert baru.

- Divergensi = selisih harga perps vs harga spot SOL di DEX, dalam persen (positif berarti harga perps di atas harga spot). TIDAK ADA ambang divergensi di sini — ambang TIDAK ditebak dari diskusi; ambang nanti ditentukan dari log spread-segar.jsonl.
- monitor-funding.mjs: tiap alert di alert-log.json membawa `konteks_spread` dari basis-onchain.json terbaru: spread_pct, spread_bps, harga spot + jam spot, harga perps + jam perps, selisih_waktu_menit (umur harga perps terhadap harga spot), perps_basi (true bila harga perps lebih tua dari harga spot lebih dari 60 menit — label tampilan saja, bukan ambang), definisi, dan teks peringatan slippage dalam bahasa sehari-hari ("Perhatian: harga perps SOL X% di atas/di bawah harga spot SOL di DEX... kalau masuk sekarang, harga eksekusi bisa meleset sekitar segitu"). Bila file basis tidak ada / spread tidak tersedia, alert tetap jalan TANPA konteks spread (konteks_spread null; tidak ada angka palsu).
- Panel Peringatan di index.html menampilkan konteks spread yang sama (teks peringatan, spread %, kedua jam, umur menit, dan definisi). Bila konteks tidak tersedia, panel menampilkan "Konteks spread SOL tidak tersedia untuk alert ini."
- basis-onchain.mjs: tiap run yang BERHASIL menambahkan SATU baris append-only ke spread-segar.jsonl: jam_run, harga_spot, jam_spot, harga_perps, jam_perps, spread_pct, spread_bps, selisih_waktu_menit, sumber. File lama tidak pernah ditulis ulang. Bila run basis gagal, file log tidak berubah.
- Catatan jujur: spread HANYA untuk SOL (satu-satunya underlying yang punya kaki onchain). 10 underlying lain tidak punya konteks spread di alertnya.
- Siklus per jam tetap scanner → ledger → monitor → basis (monitor membaca basis-onchain.json terbaru yang tersedia).
