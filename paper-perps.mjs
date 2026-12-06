// Paper perps (uang virtual): buka/tutup posisi dan funding tanpa uang asli
// dan tanpa panggilan ke bursa. Saldo virtual 10.000 USDC. Posisi HANYA dari
// pasangan yang dimonitor (yang ada di ledger-snapshots.jsonl). Leverage
// 1x-3x, default 2x. Harga dari baris terbaru ledger; bila pasangan tidak
// ada di ledger, fallback 1 panggilan CoinGecko /derivatives lewat env.mjs.
// Harga likuidasi memakai "model sederhana": long = entry x (1 - 1/leverage),
// short = entry x (1 + 1/leverage). Funding dihitung dari notional penuh
// dan dipotong/ditambah ke margin di tiap jam funding venue. Setiap aksi
// dicatat ke paper-trades.jsonl dengan label "uang virtual"; state posisi
// di paper-positions.json.
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { pilihHeader, headerOtorisasi } from "./env.mjs";
import { UNDERLYINGS } from "./scanner-perps.mjs";
import { bacaJsonl, pilihBarisTerbaru } from "./monitor-funding.mjs";

export const SALDO_AWAL_USDC = 10000;
export const LEVERAGE_DEFAULT = 2;
export const LEVERAGE_MIN = 1;
export const LEVERAGE_MAX = 3;
export const BATAS_PANGGIL_MS = 30_000;
const API_DASAR = "https://api.coingecko.com/api/v3";
export const FILE_LEDGER = "ledger-snapshots.jsonl";
export const FILE_INTERVALS = "intervals.json";
export const FILE_POSITIONS = "paper-positions.json";
export const FILE_TRADES = "paper-trades.jsonl";
export const LABEL_UANG = "uang virtual";

// Harga likuidasi (model sederhana): long = entry x (1 - 1/leverage),
// short = entry x (1 + 1/leverage). Model sederhana: likuidasi terjadi saat
// harga bergerak melawan posisi sebesar 1/leverage (rugi = margin).
export function hitungLikuidasi({ arah, entry, leverage }) {
  const e = Number(entry);
  const lev = Number(leverage);
  if (!Number.isFinite(e) || e <= 0) return null;
  if (!Number.isFinite(lev) || lev <= 0) return null;
  if (arah === "long") return e * (1 - 1 / lev);
  if (arah === "short") return e * (1 + 1 / lev);
  return null;
}

// PnL dari notional penuh dan perubahan harga relatif terhadap entry.
export function hitungPnl({ arah, notional, entry, hargaTutup }) {
  const n = Number(notional);
  const e = Number(entry);
  const h = Number(hargaTutup);
  if (!Number.isFinite(n) || !Number.isFinite(e) || !Number.isFinite(h) || e === 0) return null;
  if (arah === "long") return n * (h - e) / e;
  if (arah === "short") return n * (e - h) / e;
  return null;
}

// Perubahan margin akibat satu kali settlement funding (per interval).
// fundingPersen: funding dalam persen untuk interval ini. Funding positif
// berarti long membayar short. Long: margin berkurang; short: margin
// bertambah (bila funding positif). Kembalikan perubahan margin (bertanda).
export function hitungPerubahanMarginFunding({ notional, fundingPersen, arah }) {
  const n = Number(notional);
  const f = Number(fundingPersen);
  if (!Number.isFinite(n) || !Number.isFinite(f)) return null;
  const bayar = n * (f / 100);
  if (arah === "short") return bayar;
  if (arah === "long") return -bayar;
  return null;
}

// Funding per interval (persen) dari funding %/hari dan interval venue (jam).
export function hitungFundingPerInterval({ fundingPersenPerHari, intervalJam }) {
  const f = Number(fundingPersenPerHari);
  const jam = Number(intervalJam);
  if (!Number.isFinite(f) || !Number.isFinite(jam) || jam <= 0) return null;
  return f * (jam / 24);
}

// Interval funding venue (jam) dari intervals.json. Cocokkan berdasarkan
// kunci venue (mis. "bybit") yang terkandung di nama venue ledger
// (mis. "Bybit (Futures)"). Default 8 jam bila tidak ditemukan.
export function intervalVenue(namaVenue, daftarInterval) {
  if (Array.isArray(daftarInterval)) {
    const kunci = String(namaVenue || "").toLowerCase();
    const entri = daftarInterval.find((d) => d && d.kunci && kunci.includes(String(d.kunci).toLowerCase()));
    if (entri && Number.isFinite(Number(entri.interval_jam))) return Number(entri.interval_jam);
  }
  return 8;
}

// State posisi (saldo + posisi terbuka). Bila berkas tidak ada/rusak,
// mulai dari saldo awal dan tanpa posisi.
export function bacaState(pathState = FILE_POSITIONS) {
  const awal = { saldo_usdc: SALDO_AWAL_USDC, posisi: [], penghitung_posisi: 0 };
  if (!existsSync(pathState)) return awal;
  try {
    const s = JSON.parse(readFileSync(pathState, "utf8"));
    if (typeof s.saldo_usdc !== "number" || !Array.isArray(s.posisi)) return awal;
    return { saldo_usdc: s.saldo_usdc, posisi: s.posisi, penghitung_posisi: s.penghitung_posisi || 0 };
  } catch {
    return awal;
  }
}

export function tulisState(pathState, state) {
  writeFileSync(pathState, JSON.stringify(state, null, 2) + "\n");
}

// Catat satu aksi ke paper-trades.jsonl (append-only, satu baris JSON).
// Setiap entri membawa label "uang virtual".
export function catatTrade(pathTrades, entri) {
  appendFileSync(pathTrades, JSON.stringify({ label: LABEL_UANG, ...entri }) + "\n");
}

// Ambil JSON dari CoinGecko dengan timeout 30 detik.
async function ambilJson(url, fetchFn, headers) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(BATAS_PANGGIL_MS), headers });
  if (!res.ok) throw new Error("CoinGecko " + res.status + " untuk " + url);
  return res.json();
}

// Harga pasangan: dari baris terbaru ledger; bila pasangan tidak ada di
// ledger, fallback 1 panggilan CoinGecko /derivatives lewat env.mjs.
// Mengembalikan { harga, sumber, coin }.
export async function ambilHarga({ token, venue, symbol, fileLedger = FILE_LEDGER, fetchFn = fetch }) {
  const baris = bacaJsonl(fileLedger);
  const peta = pilihBarisTerbaru(baris);
  const kunci = token + "|" + venue + "|" + symbol;
  const entri = peta.get(kunci);
  if (entri && Number.isFinite(Number(entri.terbaru.harga))) {
    return { harga: Number(entri.terbaru.harga), sumber: FILE_LEDGER, coin: entri.terbaru.coin };
  }
  const under = UNDERLYINGS.find((u) => u.simbol === token);
  if (!under) throw new Error("pasangan " + token + " " + symbol + " @ " + venue + " tidak ada di ledger dan token tidak dikenal (tidak ada coin_id)");
  const hasilProbe = await pilihHeader({ fetchFn });
  const headers = headerOtorisasi(hasilProbe ? hasilProbe.namaHeader : undefined);
  const apiDasar = hasilProbe && hasilProbe.basisUrl ? hasilProbe.basisUrl : API_DASAR;
  const tickers = await ambilJson(apiDasar + "/derivatives?coin_ids=" + under.coin_id + "&contract_type=perpetual&per_page=250", fetchFn, headers);
  const arr = Array.isArray(tickers) ? tickers : [];
  const ticker = arr.find((t) => t && t.symbol === symbol) || null;
  if (!ticker) throw new Error("pasangan " + token + " " + symbol + " @ " + venue + " tidak ditemukan di CoinGecko /derivatives");
  const harga = Number(ticker.price);
  if (!Number.isFinite(harga) || harga <= 0) throw new Error("harga CoinGecko tidak valid untuk " + symbol);
  return { harga, sumber: "CoinGecko /derivatives", coin: under.coin_id };
}

// Buka posisi paper. Harga likuidasi dihitung dan ditampilkan SEBELUM
// posisi dibuat (model sederhana). Mengembalikan { posisi, saldo_usdc }.
export async function bukaPosisi({
  token,
  venue,
  symbol,
  arah,
  margin,
  leverage = LEVERAGE_DEFAULT,
  harga,
  fileLedger = FILE_LEDGER,
  fileState = FILE_POSITIONS,
  fileTrades = FILE_TRADES,
  fetchFn = fetch,
  jam = new Date().toISOString(),
  otomatis = false,
} = {}) {
  if (arah !== "long" && arah !== "short") throw new Error("arah harus long atau short");
  const lev = Number(leverage);
  if (!Number.isFinite(lev) || lev < LEVERAGE_MIN || lev > LEVERAGE_MAX) throw new Error("leverage harus 1x-3x");
  const m = Number(margin);
  if (!Number.isFinite(m) || m <= 0) throw new Error("margin harus > 0");
  const state = bacaState(fileState);
  if (m > state.saldo_usdc) throw new Error("margin melebihi saldo virtual (" + state.saldo_usdc + " USDC)");
  const infoHarga = harga !== undefined && harga !== null
    ? { harga: Number(harga), sumber: "argumen --harga" }
    : await ambilHarga({ token, venue, symbol, fileLedger, fetchFn });
  const entry = Number(infoHarga.harga);
  if (!Number.isFinite(entry) || entry <= 0) throw new Error("harga entry tidak valid");
  const notional = m * lev;
  const likuidasi = hitungLikuidasi({ arah, entry, leverage: lev });
  console.log("Harga likuidasi (model sederhana): " + likuidasi + " (entry " + entry + ", " + arah + " " + lev + "x, margin " + m + " USDC, notional " + notional + " USDC, sumber harga: " + infoHarga.sumber + ")");
  const id = "pos-" + (state.penghitung_posisi + 1);
  const posisi = {
    id,
    coin: infoHarga.coin || null,
    token,
    venue,
    symbol,
    arah,
    leverage: lev,
    margin: m,
    margin_awal: m,
    entry,
    notional,
    likuidasi,
    jam_buka: jam,
  };
  const saldoBaru = state.saldo_usdc - m;
  const stateBaru = { saldo_usdc: saldoBaru, posisi: [...state.posisi, posisi], penghitung_posisi: state.penghitung_posisi + 1 };
  tulisState(fileState, stateBaru);
  catatTrade(fileTrades, {
    jam,
    aksi: "open",
    id_posisi: id,
    coin: posisi.coin,
    token,
    venue,
    symbol,
    arah,
    leverage: lev,
    margin: m,
    margin_awal: m,
    entry,
    harga: entry,
    notional,
    likuidasi,
    pnl: 0,
    saldo_sesudah: saldoBaru,
    sumber_harga: infoHarga.sumber,
    ...(otomatis ? { otomatis: true } : {}),
  });
  return { posisi, saldo_usdc: saldoBaru };
}

// Tutup posisi paper pada harga tutup (dari ledger/fallback bila tidak
// diberikan). PnL dihitung dari notional penuh; margin + PnL kembali ke saldo.
export async function tutupPosisi({
  id,
  token,
  symbol,
  venue,
  harga,
  fileLedger = FILE_LEDGER,
  fileState = FILE_POSITIONS,
  fileTrades = FILE_TRADES,
  fetchFn = fetch,
  jam = new Date().toISOString(),
  otomatis = false,
} = {}) {
  const state = bacaState(fileState);
  let posisi = null;
  if (id) {
    posisi = state.posisi.find((p) => p.id === id) || null;
  } else if (token && symbol) {
    const cocok = state.posisi.filter((p) => p.token === token && p.symbol === symbol && (!venue || p.venue === venue));
    if (cocok.length === 1) posisi = cocok[0];
    else if (cocok.length > 1) throw new Error("ada " + cocok.length + " posisi cocok; tutup dengan --id");
  }
  if (!posisi) throw new Error("posisi tidak ditemukan");
  const infoHarga = harga !== undefined && harga !== null
    ? { harga: Number(harga), sumber: "argumen --harga" }
    : await ambilHarga({ token: posisi.token, venue: posisi.venue, symbol: posisi.symbol, fileLedger, fetchFn });
  const hargaTutup = Number(infoHarga.harga);
  if (!Number.isFinite(hargaTutup) || hargaTutup <= 0) throw new Error("harga tutup tidak valid");
  const pnl = hitungPnl({ arah: posisi.arah, notional: posisi.notional, entry: posisi.entry, hargaTutup });
  const kembali = posisi.margin + pnl;
  const saldoBaru = state.saldo_usdc + kembali;
  const stateBaru = { saldo_usdc: saldoBaru, posisi: state.posisi.filter((p) => p.id !== posisi.id), penghitung_posisi: state.penghitung_posisi };
  tulisState(fileState, stateBaru);
  catatTrade(fileTrades, {
    jam,
    aksi: "close",
    id_posisi: posisi.id,
    coin: posisi.coin,
    token: posisi.token,
    venue: posisi.venue,
    symbol: posisi.symbol,
    arah: posisi.arah,
    leverage: posisi.leverage,
    margin: posisi.margin,
    margin_awal: posisi.margin_awal,
    entry: posisi.entry,
    harga: hargaTutup,
    harga_tutup: hargaTutup,
    notional: posisi.notional,
    likuidasi: posisi.likuidasi,
    pnl,
    saldo_sesudah: saldoBaru,
    sumber_harga: infoHarga.sumber,
    ...(otomatis ? { otomatis: true } : {}),
  });
  return { posisi, harga_tutup: hargaTutup, pnl, saldo_usdc: saldoBaru };
}

// Terapkan satu kali settlement funding ke posisi terbuka (semua, atau satu
// pasangan bila token/symbol/venue diberikan). Funding per interval dihitung
// dari funding %/hari baris terbaru ledger dan interval venue. Funding
// positif berarti long membayar short; dihitung dari notional penuh.
export async function terapkanFunding({
  token,
  symbol,
  venue,
  fileLedger = FILE_LEDGER,
  fileIntervals = FILE_INTERVALS,
  fileState = FILE_POSITIONS,
  fileTrades = FILE_TRADES,
  jam = new Date().toISOString(),
  otomatis = false,
} = {}) {
  const state = bacaState(fileState);
  if (state.posisi.length === 0) return { diterapkan: 0, hasil: [] };
  let daftarInterval = [];
  try {
    daftarInterval = JSON.parse(readFileSync(fileIntervals, "utf8"));
  } catch {
    daftarInterval = [];
  }
  const baris = bacaJsonl(fileLedger);
  const peta = pilihBarisTerbaru(baris);
  const hasil = [];
  for (const posisi of state.posisi) {
    if (token && posisi.token !== token) continue;
    if (symbol && posisi.symbol !== symbol) continue;
    if (venue && posisi.venue !== venue) continue;
    const kunci = posisi.token + "|" + posisi.venue + "|" + posisi.symbol;
    const entri = peta.get(kunci);
    if (!entri) continue;
    const fundingPerHari = Number(entri.terbaru.funding_persen_per_hari);
    if (!Number.isFinite(fundingPerHari)) continue;
    const intervalJam = intervalVenue(posisi.venue, daftarInterval);
    const fundingPerInterval = hitungFundingPerInterval({ fundingPersenPerHari: fundingPerHari, intervalJam });
    if (fundingPerInterval === null) continue;
    const perubahan = hitungPerubahanMarginFunding({ notional: posisi.notional, fundingPersen: fundingPerInterval, arah: posisi.arah });
    if (perubahan === null) continue;
    posisi.margin = posisi.margin + perubahan;
    hasil.push({ id_posisi: posisi.id, token: posisi.token, symbol: posisi.symbol, venue: posisi.venue, perubahan_margin: perubahan, funding_persen_per_interval: fundingPerInterval, interval_jam: intervalJam, margin_baru: posisi.margin });
    catatTrade(fileTrades, {
      jam,
      aksi: "funding",
      id_posisi: posisi.id,
      coin: posisi.coin,
      token: posisi.token,
      venue: posisi.venue,
      symbol: posisi.symbol,
      arah: posisi.arah,
      leverage: posisi.leverage,
      margin: posisi.margin,
      margin_awal: posisi.margin_awal,
      entry: posisi.entry,
      harga: Number(entri.terbaru.harga),
      notional: posisi.notional,
      likuidasi: posisi.likuidasi,
      pnl: 0,
      perubahan_margin: perubahan,
      funding_persen_per_interval: fundingPerInterval,
      interval_jam: intervalJam,
      saldo_sesudah: state.saldo_usdc,
      sumber_harga: FILE_LEDGER,
      ...(otomatis ? { otomatis: true } : {}),
    });
  }
  tulisState(fileState, state);
  return { diterapkan: hasil.length, hasil };
}

// Daftar saldo + posisi terbuka (untuk perintah list).
export function daftarPosisi(pathState = FILE_POSITIONS) {
  return bacaState(pathState);
}

function parseArgs(args) {
  const o = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const kunci = args[i].slice(2);
      o[kunci] = args[i + 1];
      i++;
    }
  }
  return o;
}

async function main() {
  const args = process.argv.slice(2);
  const perintah = args[0];
  const o = parseArgs(args.slice(1));
  if (perintah === "list") {
    const state = daftarPosisi();
    console.log("Saldo virtual: " + state.saldo_usdc + " USDC (" + LABEL_UANG + ")");
    console.log("Posisi terbuka: " + state.posisi.length);
    for (const p of state.posisi) {
      console.log(" - " + p.id + " " + p.arah + " " + p.leverage + "x " + p.token + " " + p.symbol + " @ " + p.venue + " | entry " + p.entry + " | margin " + p.margin + " USDC | notional " + p.notional + " USDC | likuidasi (model sederhana) " + p.likuidasi);
    }
    return;
  }
  if (perintah === "open") {
    const hasil = await bukaPosisi({
      token: o.token,
      venue: o.venue,
      symbol: o.symbol,
      arah: o.arah,
      margin: o.margin,
      leverage: o.leverage ? Number(o.leverage) : LEVERAGE_DEFAULT,
      harga: o.harga ? Number(o.harga) : undefined,
    });
    console.log("Posisi dibuka: " + hasil.posisi.id + " " + hasil.posisi.arah + " " + hasil.posisi.leverage + "x " + hasil.posisi.token + " " + hasil.posisi.symbol + " @ " + hasil.posisi.venue + " | entry " + hasil.posisi.entry + " | margin " + hasil.posisi.margin + " USDC | saldo " + hasil.saldo_usdc + " USDC.");
    return;
  }
  if (perintah === "close") {
    const hasil = await tutupPosisi({
      id: o.id,
      token: o.token,
      symbol: o.symbol,
      venue: o.venue,
      harga: o.harga ? Number(o.harga) : undefined,
    });
    console.log("Posisi ditutup: " + hasil.posisi.id + " " + hasil.posisi.token + " " + hasil.posisi.symbol + " @ " + hasil.posisi.venue + " | tutup " + hasil.harga_tutup + " | PnL " + hasil.pnl + " USDC | saldo " + hasil.saldo_usdc + " USDC.");
    return;
  }
  if (perintah === "funding") {
    const hasil = await terapkanFunding({ token: o.token, symbol: o.symbol, venue: o.venue });
    console.log("Funding diterapkan ke " + hasil.diterapkan + " posisi.");
    for (const h of hasil.hasil) {
      console.log(" - " + h.id_posisi + " " + h.token + " " + h.symbol + " @ " + h.venue + " | perubahan margin " + h.perubahan_margin + " USDC (funding " + h.funding_persen_per_interval + "% per " + h.interval_jam + " jam) | margin baru " + h.margin_baru + " USDC.");
    }
    return;
  }
  console.log("Pakai: node paper-perps.mjs list | open --token T --venue V --symbol S --arah long|short --margin M [--leverage L] [--harga H] | close [--id ID | --token T --symbol S [--venue V]] [--harga H] | funding [--token T --symbol S --venue V]");
}

// Import guard: main() hanya jalan bila file dieksekusi langsung,
// bukan saat di-import oleh tes.
const dijalankanLangsung =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (dijalankanLangsung) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
