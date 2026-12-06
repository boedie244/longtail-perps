// basis-onchain.mjs -- Panel selisih harga spot SOL (DEX Solana, endpoint onchain
// CoinGecko) vs harga perps SOL. TAMPILAN SAJA: spread TIDAK masuk skor
// (skor_tidak_terpengaruh: true di basis-onchain.json).
// Spot: GET /onchain/networks/solana/tokens/{SOL_MINT}/pools, pilih pool
// SOL/USDC atau SOL/USDT dengan reserve_in_usd terbesar.
// Perps: harga live dari /derivatives (1 panggilan); bila live gagal,
// fallback ke pasangan SOL teratas (volume_24j terbesar) dari
// scanned-pairs.json + baris terbaru ledger-snapshots.jsonl. Harga perps
// yang umurnya > 30 menit ditandai perps_basi: true.
// Bila run gagal, basis-onchain.json lama TIDAK disentuh dan proses keluar
// dengan kode non-nol.

import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { pilihHeader, headerOtorisasi } from "./env.mjs";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export const POOL_ORCA_LAMA = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
export const API_DASAR = "https://api.coingecko.com/api/v3";
export const BATAS_PANGGIL_MS = 30_000;
export const FILE_SCANNED = "scanned-pairs.json";
export const FILE_LEDGER = "ledger-snapshots.jsonl";
export const FILE_OUT = "basis-onchain.json";
export const FILE_LOG_SPREAD = "spread-segar.jsonl";
export const AMBANG_RESERVE_USD = 1_000_000;
export const AMBANG_BASI_MENIT = 30;

function angka(x) {
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

export function hitungSpread(hargaPerps, hargaSpot) {
  const p = angka(hargaPerps);
  const s = angka(hargaSpot);
  if (p === null || s === null || s === 0) return null;
  const spreadPersen = ((p - s) / s) * 100;
  return { spread_persen: spreadPersen, spread_bps: spreadPersen * 100 };
}

function idToken(mint) {
  return "solana_" + mint;
}

export function pilihPoolTerbesar(pools) {
  let terbaik = null;
  let orcaLama = null;
  const daftar = Array.isArray(pools) ? pools : [];
  for (const pool of daftar) {
    const at = pool && pool.attributes ? pool.attributes : {};
    const rel = pool && pool.relationships ? pool.relationships : {};
    const baseId = rel.base_token && rel.base_token.data ? rel.base_token.data.id : null;
    const quoteId = rel.quote_token && rel.quote_token.data ? rel.quote_token.data.id : null;
    const solBase = baseId === idToken(SOL_MINT);
    const solQuote = quoteId === idToken(SOL_MINT);
    if (!solBase && !solQuote) continue;
    const lainId = solBase ? quoteId : baseId;
    const lainMint = lainId ? String(lainId).replace("solana_", "") : "";
    const nama = String(at.name || "").toUpperCase();
    const pasStable = lainMint === USDC_MINT || lainMint === USDT_MINT;
    const pasNama = nama.indexOf("SOL") >= 0 && (nama.indexOf("USDC") >= 0 || nama.indexOf("USDT") >= 0);
    if (!pasStable && !pasNama) continue;
    const stablecoin = lainMint === USDC_MINT ? "USDC" : (lainMint === USDT_MINT ? "USDT" : (nama.indexOf("USDC") >= 0 ? "USDC" : "USDT"));
    const reserve = angka(at.reserve_in_usd);
    const hargaSpot = solBase ? angka(at.base_token_price_usd) : angka(at.quote_token_price_usd);
    const dex = rel.dex && rel.dex.data ? rel.dex.data.id : null;
    const info = {
      alamat_pool: at.address || null,
      dex: dex,
      nama_pool: at.name || null,
      stablecoin: stablecoin,
      reserve_in_usd: reserve,
      volume_24j_usd: at.volume_usd ? angka(at.volume_usd.h24) : null,
      harga_spot_usd: hargaSpot,
    };
    if (info.alamat_pool === POOL_ORCA_LAMA) orcaLama = info;
    if (reserve === null || hargaSpot === null) continue;
    if (!terbaik || reserve > terbaik.reserve_in_usd) terbaik = info;
  }
  if (!terbaik) return null;
  return { pool: terbaik, pool_orca_lama: orcaLama };
}

export function pilihPerpsTeratas(scanned, barisLedger) {
  const daftar = scanned && Array.isArray(scanned.semua_diskor) ? scanned.semua_diskor : [];
  const sol = daftar.filter((p) => p && p.coin_id === "solana");
  if (sol.length === 0) return null;
  const terbaru = {};
  for (const r of barisLedger || []) {
    if (!r || r.token !== "SOL") continue;
    const k = r.venue + "|" + r.symbol;
    if (!terbaru[k] || String(r.jam_run) > String(terbaru[k].jam_run)) terbaru[k] = r;
  }
  let terbaik = null;
  for (const p of sol) {
    const baris = terbaru[p.venue + "|" + p.pasangan];
    if (!baris) continue;
    const vol = angka(baris.volume_24j);
    const harga = angka(baris.harga);
    if (vol === null || harga === null) continue;
    if (!terbaik || vol > terbaik.volume_24j) {
      terbaik = {
        pasangan: p.pasangan,
        venue: p.venue,
        harga: harga,
        volume_24j: vol,
        jam_run: baris.jam_run || null,
        jam_harga: baris.jam_run || null,
        sumber_harga: "ledger-snapshots.jsonl",
      };
    }
  }
  return terbaik;
}

async function ambilJson(url, headers, fetchFn) {
  const res = await fetchFn(url, { headers: headers, signal: AbortSignal.timeout(BATAS_PANGGIL_MS) });
  if (!res.ok) throw new Error("CoinGecko " + res.status + " untuk " + url);
  return res.json();
}

export async function ambilSpotSol({ fetchFn = fetch, apiDasar = API_DASAR, headers = {} } = {}) {
  const url = apiDasar + "/onchain/networks/solana/tokens/" + SOL_MINT + "/pools";
  const json = await ambilJson(url, headers, fetchFn);
  const pools = json && Array.isArray(json.data) ? json.data : [];
  const hasil = pilihPoolTerbesar(pools);
  if (!hasil) throw new Error("tidak ada pool SOL/USDC atau SOL/USDT di respons onchain");
  return hasil;
}

export async function ambilPerpsSolLive({ fetchFn = fetch, apiDasar = API_DASAR, headers = {} } = {}) {
  const url = apiDasar + "/derivatives?coin_ids=solana&contract_type=perpetual&per_page=250";
  const json = await ambilJson(url, headers, fetchFn);
  const tickers = Array.isArray(json) ? json : [];
  let terbaik = null;
  for (const t of tickers) {
    const vol = angka(t.volume_24h);
    const harga = angka(t.price);
    if (vol === null || harga === null) continue;
    if (!terbaik || vol > terbaik.volume_24j) {
      terbaik = {
        pasangan: t.symbol,
        venue: t.market,
        harga: harga,
        volume_24j: vol,
        jam_run: null,
        jam_harga: t.last_traded_at || t.updated_at || null,
        sumber_harga: "CoinGecko /derivatives live",
      };
    }
  }
  if (!terbaik) throw new Error("tidak ada ticker perps SOL di respons /derivatives");
  return terbaik;
}

function bacaJsonLokal(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error("gagal membaca " + path + ": " + e.message);
  }
}

function bacaJsonl(path) {
  try {
    const teks = readFileSync(path, "utf8");
    const baris = [];
    for (const l of teks.split(String.fromCharCode(10))) {
      const t = l.trim();
      if (!t) continue;
      try {
        baris.push(JSON.parse(t));
      } catch (e) {
        // lewati baris rusak
      }
    }
    return baris;
  } catch (e) {
    return [];
  }
}

// ---- Log spread segar (Opsi 4) ----
// Tiap run basis yang BERHASIL menambahkan SATU baris append-only ke
// spread-segar.jsonl (jam_run, harga spot + jam_spot, harga perps +
// jam_perps, spread_pct, spread_bps, selisih_waktu_menit, sumber). File
// lama tidak pernah ditulis ulang. Bila run gagal (melempar sebelum file
// out ditulis), log tidak berubah. Log ini bukti buat Opsi 1 nanti:
// ambang divergensi ditentukan dari log, bukan ditebak di sini.

// Ubah jam (ISO atau Unix) ke milidetik; null bila tidak bisa dibaca.
function keMsJam(x) {
  if (typeof x === "number") return x < 100000000000 ? x * 1000 : x;
  const t = Date.parse(x);
  return Number.isNaN(t) ? null : t;
}

// Selisih umur (menit) harga perps terhadap harga spot: positif berarti
// harga perps lebih tua dari harga spot. Null bila salah satu jam tidak
// bisa dibaca.
export function hitungSelisihMenit(jamSpot, jamPerps) {
  const tSpot = keMsJam(jamSpot);
  const tPerps = keMsJam(jamPerps);
  if (tSpot == null || tPerps == null) return null;
  return (tSpot - tPerps) / 60000;
}

// Bangun satu baris log spread-segar.jsonl dari hasil jalankanBasis.
// Kembalikan null bila datanya tidak lengkap (tidak ada yang dicatat).
export function buatBarisLogSpread(hasil) {
  if (!hasil || typeof hasil !== "object") return null;
  const spreadPct = Number(hasil.spread_persen);
  const spreadBps = Number(hasil.spread_bps);
  if (!Number.isFinite(spreadPct) || !Number.isFinite(spreadBps)) return null;
  const spot = hasil.spot || {};
  const perps = hasil.perps || {};
  const hargaSpot = Number(spot.harga_usd != null ? spot.harga_usd : spot.harga);
  const hargaPerps = Number(perps.harga);
  if (!Number.isFinite(hargaSpot) || !Number.isFinite(hargaPerps)) return null;
  const jamSpot = spot.jam || hasil.jam || null;
  const jamPerps = perps.jam_harga || perps.jam_run || null;
  if (!jamSpot || !jamPerps) return null;
  const selisih = hitungSelisihMenit(jamSpot, jamPerps);
  if (selisih == null) return null;
  return {
    jam_run: hasil.jam,
    harga_spot: hargaSpot,
    jam_spot: jamSpot,
    harga_perps: hargaPerps,
    jam_perps: jamPerps,
    spread_pct: spreadPct,
    spread_bps: spreadBps,
    selisih_waktu_menit: Math.round(selisih * 10) / 10,
    umur_perps_menit: Math.round(selisih * 10) / 10,
    perps_basi: selisih > AMBANG_BASI_MENIT,
    sumber: "basis-onchain.json (CoinGecko /onchain + ledger-snapshots.jsonl)",
  };
}

export async function jalankanBasis({ fileScanned = FILE_SCANNED, fileLedger = FILE_LEDGER, fileOut = FILE_OUT, fileLogSpread = null, fetchFn = fetch, jam = new Date().toISOString() } = {}) {
  let apiDasar = API_DASAR;
  let headers = {};
  try {
    const hasilProbe = await pilihHeader({ fetchFn: fetchFn });
    headers = headerOtorisasi(hasilProbe && hasilProbe.namaHeader);
    apiDasar = (hasilProbe && hasilProbe.basisUrl) || API_DASAR;
  } catch (e) {
    if (String(e.message).startsWith("kedua header CoinGecko ditolak")) throw e;
    console.warn("peringatan: probe header gagal (" + e.message + ") -- lanjut tanpa header kunci.");
  }
  const scanned = bacaJsonLokal(fileScanned);
  const barisLedger = bacaJsonl(fileLedger);
  let perps = null;
  try {
    perps = await ambilPerpsSolLive({ fetchFn: fetchFn, apiDasar: apiDasar, headers: headers });
  } catch (e) {
    console.warn("peringatan: harga perps live gagal (" + e.message + ") -- fallback ke ledger.");
  }
  if (!perps) perps = pilihPerpsTeratas(scanned, barisLedger);
  if (!perps) throw new Error("tidak ada harga perps SOL (live gagal dan ledger kosong)");
  const spot = await ambilSpotSol({ fetchFn: fetchFn, apiDasar: apiDasar, headers: headers });
  const spread = hitungSpread(perps.harga, spot.pool.harga_spot_usd);
  if (!spread) throw new Error("spread tidak bisa dihitung (harga spot/perps tidak valid)");
  // Umur harga perps (menit) dari timestamp harga; bila tidak ada
  // timestamp, pakai waktu ambil (jam) sehingga umur = 0.
  const jamPerps = perps.jam_harga || perps.jam_run || jam;
  const umurPerps = hitungSelisihMenit(jam, jamPerps);
  const perpsBasi = umurPerps !== null && umurPerps > AMBANG_BASI_MENIT;
  const poolLama = spot.pool_orca_lama;
  const masihTerbesar = poolLama !== null && poolLama.alamat_pool === spot.pool.alamat_pool;
  const catatanPool = masihTerbesar
    ? "The old Orca SOL/USDC pool is still the largest (highest reserve_in_usd)."
    : "The old Orca SOL/USDC pool is no longer the largest; using the pool with the largest reserve_in_usd.";
  const peringatan = spot.pool.reserve_in_usd !== null && spot.pool.reserve_in_usd < AMBANG_RESERVE_USD
    ? "small pool reserve (< 1.000.000 USD): spot price less reliable"
    : null;
  const hasil = {
    jam: jam,
    token: "SOL",
    coin_id: "solana",
    spot: {
      harga_usd: spot.pool.harga_spot_usd,
      pool: spot.pool.nama_pool,
      alamat_pool: spot.pool.alamat_pool,
      dex: spot.pool.dex,
      stablecoin: spot.pool.stablecoin,
      reserve_in_usd: spot.pool.reserve_in_usd,
      volume_24j_usd: spot.pool.volume_24j_usd,
      sumber: "CoinGecko /onchain/networks/solana/tokens/{SOL_MINT}/pools",
    },
    perps: {
      pasangan: perps.pasangan,
      venue: perps.venue,
      harga: perps.harga,
      volume_24j: perps.volume_24j,
      jam_run: perps.jam_run,
      jam_harga: jamPerps,
      umur_perps_menit: umurPerps === null ? null : Math.round(umurPerps * 10) / 10,
      perps_basi: perpsBasi,
      sumber_harga: perps.sumber_harga,
    },
    spread_persen: spread.spread_persen,
    spread_bps: spread.spread_bps,
    skor_tidak_terpengaruh: true,
    peringatan_likuiditas: peringatan,
    pool_orca_lama_masih_terbesar: masihTerbesar,
    pool_orca_lama_ditemukan: poolLama !== null,
    pool_orca_lama_reserve_in_usd: poolLama ? poolLama.reserve_in_usd : null,
    catatan_pool: catatanPool,
  };
  writeFileSync(fileOut, JSON.stringify(hasil, null, 2) + String.fromCharCode(10));
  // Log spread segar (Opsi 4): satu baris append-only per run yang berhasil.
  // Bila run gagal (melempar sebelum titik ini), log tidak berubah.
  if (fileLogSpread) {
    const barisLog = buatBarisLogSpread(hasil);
    if (barisLog) appendFileSync(fileLogSpread, JSON.stringify(barisLog) + String.fromCharCode(10));
  }
  return hasil;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--help") args.help = true;
    else if (argv[i] === "--out" && argv[i + 1]) args.out = argv[++i];
    else if (argv[i] === "--file" && argv[i + 1]) args.file = argv[++i];
    else if (argv[i] === "--ledger" && argv[i + 1]) args.ledger = argv[++i];
    else if (argv[i] === "--log" && argv[i + 1]) args.log = argv[++i];
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log("Penggunaan: node basis-onchain.mjs [--file scanned-pairs.json] [--ledger ledger-snapshots.jsonl] [--out basis-onchain.json] [--log spread-segar.jsonl]");
    console.log("Panel selisih harga spot SOL (DEX Solana, onchain CoinGecko) vs perps. TAMPILAN SAJA, tidak masuk skor.");
    return;
  }
  try {
    const hasil = await jalankanBasis({ fileScanned: args.file || FILE_SCANNED, fileLedger: args.ledger || FILE_LEDGER, fileOut: args.out || FILE_OUT, fileLogSpread: args.log || FILE_LOG_SPREAD });
    console.log("Basis onchain SOL: spot " + hasil.spot.harga_usd + " USD (" + hasil.spot.dex + ", pool " + hasil.spot.alamat_pool + ", reserve " + hasil.spot.reserve_in_usd + " USD) | perps " + hasil.perps.harga + " (" + hasil.perps.pasangan + " @ " + hasil.perps.venue + ") | spread " + hasil.spread_persen.toFixed(4) + "% (" + hasil.spread_bps.toFixed(2) + " bps)" + (hasil.peringatan_likuiditas ? " | PERINGATAN: " + hasil.peringatan_likuiditas : ""));
    console.log("Ditulis ke " + (args.out || FILE_OUT) + " + log spread ke " + (args.log || FILE_LOG_SPREAD) + " -- skor tidak terpengaruh.");
  } catch (e) {
    console.error("basis-onchain gagal: " + e.message + " -- file lama tidak disentuh.");
    process.exitCode = 1;
  }
}

const dijalankanLangsung = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (dijalankanLangsung) main();
