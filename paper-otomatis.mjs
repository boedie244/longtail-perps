// Auto-trading paper (uang virtual): buka dan tutup posisi otomatis dari
// hasil scanner terbaru (scanned-pairs.json) + harga terbaru ledger.
// - Buka: pasangan lolos gate (skor total >= 40 DAN |funding %/hari| >= 0,05)
//   DAN aturan arah C memberi LONG atau SHORT ("tidak entry" = jangan buka).
// - Ukuran: margin 50 USDC per posisi, leverage 2x, maks 3 posisi terbuka.
// - Tutup: otomatis bila umur posisi >= 24 jam, di harga ledger terbaru,
//   dengan funding diterapkan dulu (logika funding yang sudah ada).
// - Semua aksi dicatat ke paper-trades.jsonl (label "uang virtual" +
//   penanda "otomatis"); state tetap di paper-positions.json.
// - Aman diulang tiap jam (idempotent): run kedua tidak membuka duplikat
//   dan tidak menutup posisi yang belum 24 jam.
// - TIDAK ada uang beneran, TIDAK ada order ke exchange mana pun.
// - Aturan keluar beneran (TP/SL) TIDAK dibuat di sini; dirancang sesudah
//   uji akurasi 7-8 Des dari MAE.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  bukaPosisi,
  tutupPosisi,
  terapkanFunding,
  bacaState,
  catatTrade,
  FILE_POSITIONS,
  FILE_TRADES,
  FILE_LEDGER,
  FILE_INTERVALS,
} from "./paper-perps.mjs";

export const MARGIN_OTOMATIS_USDC = 50;
export const LEVERAGE_OTOMATIS = 2;
export const MAKS_POSISI_TERBUKA = 3;
export const UMUR_TUTUP_MS = 24 * 60 * 60 * 1000;
export const SKOR_MIN_LOLOS = 40;
export const FUNDING_MIN_LOLOS = 0.05;
export const FILE_SCAN = "scanned-pairs.json";

export function lolosGate(pasangan) {
  const skor = Number(pasangan.skor_total);
  const funding = Number(pasangan.funding_persen_per_hari);
  return (
    Number.isFinite(skor) &&
    Number.isFinite(funding) &&
    skor >= SKOR_MIN_LOLOS &&
    Math.abs(funding) >= FUNDING_MIN_LOLOS
  );
}

export function arahPaper(arahScanner) {
  if (arahScanner === "LONG") return "long";
  if (arahScanner === "SHORT") return "short";
  return null;
}

export function kunciPasangan({ token, venue, symbol }) {
  return token + "|" + venue + "|" + symbol;
}

function bacaScan(fileScan) {
  let isi;
  try {
    isi = readFileSync(fileScan, "utf8");
  } catch (e) {
    throw new Error("tidak bisa membaca " + fileScan + ": " + e.message);
  }
  let data;
  try {
    data = JSON.parse(isi);
  } catch (e) {
    throw new Error("isi " + fileScan + " bukan JSON valid: " + e.message);
  }
  if (Array.isArray(data.top_10_lolos) === false) {
    throw new Error(fileScan + " tidak punya top_10_lolos (array)");
  }
  return data;
}

function catatLewat({ fileTrades, jam, token, venue, symbol, arah, skor_total, funding_persen_per_hari, alasan }) {
  catatTrade(fileTrades, {
    jam,
    aksi: "skip",
    token,
    venue,
    symbol,
    arah,
    skor_total,
    funding_persen_per_hari,
    alasan,
    otomatis: true,
  });
}

export async function jalankanOtomatis({
  fileScan = FILE_SCAN,
  fileLedger = FILE_LEDGER,
  fileIntervals = FILE_INTERVALS,
  fileState = FILE_POSITIONS,
  fileTrades = FILE_TRADES,
  fetchFn = fetch,
  jam = new Date().toISOString(),
} = {}) {
  const hasil = {
    jam,
    dibuka: [],
    ditutup: [],
    dilewati: [],
    gagal: [],
    saldo_usdc: null,
    posisi_terbuka: 0,
  };
  const dataScan = bacaScan(fileScan);
  const sekarang = Date.parse(jam);
  if (Number.isFinite(sekarang) === false) throw new Error("jam tidak valid: " + jam);

  // 1. Tutup dulu posisi yang umurnya sudah >= 24 jam.
  //    Funding diterapkan dulu (logika funding yang sudah ada),
  //    lalu tutup di harga ledger terbaru.
  let state = bacaState(fileState);
  const daftarTutup = state.posisi.slice();
  for (const posisi of daftarTutup) {
    const umurMs = sekarang - Date.parse(posisi.jam_buka);
    if (Number.isFinite(umurMs) === false || umurMs < UMUR_TUTUP_MS) continue;
    try {
      await terapkanFunding({
        token: posisi.token,
        symbol: posisi.symbol,
        venue: posisi.venue,
        fileLedger,
        fileIntervals,
        fileState,
        fileTrades,
        otomatis: true,
        jam,
      });
      const tutup = await tutupPosisi({
        id: posisi.id,
        fileLedger,
        fileState,
        fileTrades,
        fetchFn,
        otomatis: true,
        jam,
      });
      hasil.ditutup.push({
        id_posisi: posisi.id,
        token: posisi.token,
        venue: posisi.venue,
        symbol: posisi.symbol,
        arah: posisi.arah,
        harga_tutup: tutup.harga_tutup,
        pnl: tutup.pnl,
        saldo_usdc: tutup.saldo_usdc,
      });
    } catch (e) {
      hasil.gagal.push({
        tahap: "tutup",
        id_posisi: posisi.id,
        token: posisi.token,
        venue: posisi.venue,
        symbol: posisi.symbol,
        alasan: e.message,
      });
    }
  }

  // 2. Buka posisi baru dari pasangan lolos + arah C.
  state = bacaState(fileState);
  const kunciTerbuka = new Set(state.posisi.map((p) => kunciPasangan(p)));
  let slot = MAKS_POSISI_TERBUKA - state.posisi.length;
  for (const entri of dataScan.top_10_lolos) {
    const token = entri.simbol;
    const venue = entri.venue;
    const symbol = entri.pasangan;
    const arah = entri.arah;
    const skor = Number(entri.skor_total);
    const funding = Number(entri.funding_persen_per_hari);
    const info = {
      token,
      venue,
      symbol,
      arah,
      skor_total: skor,
      funding_persen_per_hari: funding,
    };
    if (token === undefined || token === null || token === "" || venue === undefined || venue === null || venue === "" || symbol === undefined || symbol === null || symbol === "") {
      const alasan = "scan entry incomplete: token/venue/symbol missing";
      catatLewat({ fileTrades, jam, ...info, alasan });
      hasil.dilewati.push({ ...info, alasan });
      continue;
    }
    if (lolosGate(entri) === false) {
      const alasan =
        "does not pass gate: score " + skor + " (min " + SKOR_MIN_LOLOS + "), |funding| " + Math.abs(funding) + " %/day (min " + FUNDING_MIN_LOLOS + ")";
      catatLewat({ fileTrades, jam, ...info, alasan });
      hasil.dilewati.push({ ...info, alasan });
      continue;
    }
    const arahKecil = arahPaper(arah);
    if (arahKecil === null) {
      const alasan = "no entry: " + (entri.alasan_arah || "direction rule C does not give LONG or SHORT");
      catatLewat({ fileTrades, jam, ...info, alasan });
      hasil.dilewati.push({ ...info, alasan });
      continue;
    }
    const kunci = kunciPasangan({ token, venue, symbol });
    if (kunciTerbuka.has(kunci)) {
      const alasan = "position already open for " + kunci;
      catatLewat({ fileTrades, jam, ...info, alasan });
      hasil.dilewati.push({ ...info, alasan });
      continue;
    }
    if (slot <= 0) {
      const alasan = "max " + MAKS_POSISI_TERBUKA + " open positions reached";
      catatLewat({ fileTrades, jam, ...info, alasan });
      hasil.dilewati.push({ ...info, alasan });
      continue;
    }
    try {
      const buka = await bukaPosisi({
        token,
        venue,
        symbol,
        arah: arahKecil,
        margin: MARGIN_OTOMATIS_USDC,
        leverage: LEVERAGE_OTOMATIS,
        fileLedger,
        fileState,
        fileTrades,
        fetchFn,
        otomatis: true,
        jam,
      });
      hasil.dibuka.push({
        id_posisi: buka.posisi.id,
        token,
        venue,
        symbol,
        arah: arahKecil,
        entry: buka.posisi.entry,
        margin: MARGIN_OTOMATIS_USDC,
        leverage: LEVERAGE_OTOMATIS,
        saldo_usdc: buka.saldo_usdc,
      });
      kunciTerbuka.add(kunci);
      slot -= 1;
    } catch (e) {
      hasil.gagal.push({
        tahap: "buka",
        token,
        venue,
        symbol,
        arah: arahKecil,
        alasan: e.message,
      });
    }
  }

  state = bacaState(fileState);
  hasil.saldo_usdc = state.saldo_usdc;
  hasil.posisi_terbuka = state.posisi.length;
  return hasil;
}

async function main() {
  const hasil = await jalankanOtomatis();
  console.log(
    "auto paper " + hasil.jam + ": dibuka " + hasil.dibuka.length +
    ", ditutup " + hasil.ditutup.length +
    ", dilewati " + hasil.dilewati.length +
    ", gagal " + hasil.gagal.length +
    ", saldo " + hasil.saldo_usdc + " USDC, posisi terbuka " + hasil.posisi_terbuka
  );
  for (const d of hasil.dibuka) {
    console.log("  buka " + d.id_posisi + " " + d.arah + " " + d.token + " " + d.symbol + " @ " + d.venue + " entry " + d.entry);
  }
  for (const d of hasil.ditutup) {
    console.log("  tutup " + d.id_posisi + " " + d.token + " " + d.symbol + " @ " + d.venue + " harga " + d.harga_tutup + " pnl " + d.pnl);
  }
  for (const d of hasil.dilewati) {
    console.log("  lewati " + d.token + " " + d.symbol + " @ " + d.venue + ": " + d.alasan);
  }
  for (const d of hasil.gagal) {
    console.log("  gagal " + d.tahap + " " + (d.id_posisi || d.token) + " " + (d.symbol || "") + ": " + d.alasan);
  }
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
