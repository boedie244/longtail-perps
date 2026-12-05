// ledger-snapshot.mjs -- snapshot per pasangan yang dimonitor (terbaik per venue
// per underlying) ke ledger-snapshots.jsonl, 1 baris JSONL per pasangan per run.
// Data diambil live sendiri per underlying (2 panggilan CoinGecko per coin);
// scanned-pairs.json hanya dipakai sebagai referensi ranking, bukan sumber data,
// supaya failure surface scanner dan ledger terpisah.
import { readFileSync, appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  normalisasiPasangan,
  cariIntervalVenue,
  UNDERLYINGS,
  BATAS_PANGGIL_MS,
} from "./scanner-perps.mjs";
import { pilihHeader, headerOtorisasi } from "./env.mjs";

const API_DASAR = "https://api.coingecko.com/api/v3";
const DIR = dirname(fileURLToPath(import.meta.url));

// Baca file JSON lokal. Menyebut nama file bila hilang/rusak.
export function bacaJsonLokal(namaFile) {
  const path = resolve(DIR, namaFile);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`gagal membaca file lokal ${namaFile}: ${e.message}`);
  }
}

async function ambilJson(url, fetchFn = fetch, headers = {}) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(BATAS_PANGGIL_MS), headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} untuk ${url}`);
  return res.json();
}

// Kandidat nama field perubahan OI 24j pada /derivatives/underlyings.
const FIELD_DELTA_OI = [
  "open_interest_change_percentage_24h",
  "open_interest_usd_24h_change",
  "open_interest_change_24h",
  "open_interest_usd_change_24h",
  "open_interest_percentage_change_24h",
  "oi_change_24h",
];

function ambilDeltaOi(datumUnderlying) {
  if (!datumUnderlying) return { deltaOi24jPersen: null, sumber_delta_oi: "tidak_tersedia" };
  for (const f of FIELD_DELTA_OI) {
    if (typeof datumUnderlying[f] === "number") {
      return { deltaOi24jPersen: datumUnderlying[f], sumber_delta_oi: f };
    }
  }
  return { deltaOi24jPersen: null, sumber_delta_oi: "tidak_tersedia" };
}

function angka(x) {
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

export async function jalankanLedger({
  fetchFn = fetch,
  tulisFile = true,
  jamRun = new Date(),
  file = "ledger-snapshots.jsonl",
  intervalsPath = "intervals.json",
  scannedPath = "scanned-pairs.json",
} = {}) {
  const jamRunIso = new Date(jamRun).toISOString();
  // intervals.json wajib ada -- tanpa ini normalisasi tidak bisa jalan.
  const intervalsData = bacaJsonLokal(intervalsPath);
  const venues = intervalsData.venues ?? [];
  // Header + host otorisasi CoinGecko (dari .env via env.mjs). Bila tidak ada
  // kombinasi yang mengembalikan 200, berhenti -- jangan lanjut tanpa kunci.
  let headers = {};
  let apiDasar = API_DASAR;
  try {
    const hasilProbe = await pilihHeader({ fetchFn });
    headers = headerOtorisasi(hasilProbe?.namaHeader);
    apiDasar = hasilProbe?.basisUrl ?? API_DASAR;
  } catch (e) {
    if (String(e.message).startsWith("kedua header CoinGecko ditolak")) throw e;
    console.warn("peringatan: probe header gagal (" + e.message + ") -- lanjut tanpa header kunci.");
  }


  // scanned-pairs.json hanya referensi ranking; bila hilang/rusak, lanjut tanpa referensi.
  let top10 = new Set();
  try {
    const referensi = bacaJsonLokal(scannedPath);
    top10 = new Set((referensi?.top_10_lolos ?? []).map((p) => `${p.venue}|${p.pasangan}`));
  } catch (e) {
    console.warn(`peringatan: ${e.message} -- ledger jalan tanpa referensi ranking scanner.`);
  }

  const baris = [];
  const koinGagal = [];
  let jumlahBerhasil = 0;

  for (const u of UNDERLYINGS) {
    try {
      const derivs = await ambilJson(
        `${apiDasar}/derivatives?coin_ids=${u.coin_id}&contract_type=perpetual&per_page=250`,
        fetchFn,
        headers,
      );
      let deltaOi = null;
      let sumberDeltaOi = "tidak_tersedia";
      try {
        const unders = await ambilJson(`${apiDasar}/derivatives/underlyings?ids=${u.coin_id}`, fetchFn, headers);
        const arr = Array.isArray(unders) ? unders : [];
        const datum = arr.find((x) => x && x.id === u.coin_id) ?? null;
        ({ deltaOi24jPersen: deltaOi, sumber_delta_oi: sumberDeltaOi } = ambilDeltaOi(datum));
      } catch (e) {
        sumberDeltaOi = "gagal_diambil";
      }
      const daftar = Array.isArray(derivs) ? derivs : [];
      const terbaikPerVenue = new Map();
      for (const entri of daftar) {
        const venue = cariIntervalVenue(entri.market, venues);
        if (!venue) continue;
        const p = normalisasiPasangan(entri, {
          intervalJam: venue.interval_jam,
          deltaOi24jPersen: deltaOi,
          sumberDeltaOi,
          coinId: u.coin_id,
          simbol: u.simbol,
          jamRun: jamRunIso,
        });
        if (p.dilewati) continue;
        const lama = terbaikPerVenue.get(p.venue);
        if (!lama || p.skor_total > lama.p.skor_total) terbaikPerVenue.set(p.venue, { p, entri });
      }
      for (const { p, entri } of terbaikPerVenue.values()) {
        baris.push({
          jam_run: jamRunIso,
          coin: p.coin_id,
          underlying: p.simbol,
          token: entri.index_id ?? p.simbol,
          venue: p.venue,
          symbol: p.pasangan,
          funding_persen_per_hari: p.funding_persen_per_hari,
          oi_usd: angka(entri.open_interest_usd),
          basis: angka(entri.basis),
          basis_pct: p.basis_persen,
    basis_mencurigakan: p.basis_mencurigakan,
    selisih_basis_persen: p.selisih_basis_persen,
          harga: angka(entri.price),
          volume_24j: angka(entri.volume_24h),
          skor_total: p.skor_total,
          sub_skor: p.sub_skor,
          arah: p.arah,
          jam_update: p.jam_update,
          sumber: "CoinGecko /derivatives + /derivatives/underlyings",
          sumber_delta_oi: p.sumber_delta_oi,
          di_top_10_scanner: top10.has(`${p.venue}|${p.pasangan}`),
        });
      }
      jumlahBerhasil += 1;
    } catch (e) {
      koinGagal.push({ coin_id: u.coin_id, simbol: u.simbol, error: e.message });
    }
  }

  // Append-only: tulis SEMUA baris run ini sekaligus, HANYA sesudah semua fetch
  // selesai. Bila tidak ada baris (semua coin gagal), file tidak berubah.
  if (tulisFile && baris.length > 0) {
    appendFileSync(file, baris.map((b) => JSON.stringify(b)).join("\n") + "\n", "utf8");
  }

  return {
    jam_run: jamRunIso,
    baris,
    jumlah_koin_berhasil: jumlahBerhasil,
    jumlah_koin_gagal: koinGagal.length,
    koin_gagal: koinGagal,
  };
}

async function main() {
  const hasil = await jalankanLedger();
  console.log(
    `Ledger: ${hasil.jumlah_koin_berhasil} koin berhasil, ${hasil.jumlah_koin_gagal} gagal; ` +
      `${hasil.baris.length} baris ditambahkan ke ledger-snapshots.jsonl.`,
  );
  if (hasil.koin_gagal.length > 0) {
    for (const g of hasil.koin_gagal) console.error(`gagal: ${g.coin_id}: ${g.error}`);
  }
  if (hasil.jumlah_koin_berhasil === 0) {
    console.error("SEMUA koin gagal; ledger tidak berubah.");
    process.exitCode = 1;
  }
}

// Import guard: main() hanya jalan bila file dieksekusi langsung.
const dijalankanLangsung =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (dijalankanLangsung) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
