// Monitor funding perps: baca baris terbaru tiap pasangan dari
// ledger-snapshots.jsonl, beri alert bila |funding %/hari| melewati ambang.
// Ambang (desain final, TIDAK berubah): Waspada >= 0,15 %/hari,
// Ekstrem >= 0,45 %/hari. Alert ditulis append-only (satu baris JSON per
// alert) ke alert-log.json. Arah dihitung ulang lewat tentukanArah (aturan
// arah C) dengan konteks tren live (delta OI + perubahan harga dari
// CoinGecko); bila tren live gagal, alert tetap keluar dengan konteks tren
// null dan arah dari baris ledger. Modul ini memakai env.mjs untuk header
// kunci CoinGecko (sama seperti scanner dan ledger).
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tentukanArah } from "./arah-perps.mjs";
import { pilihHeader, headerOtorisasi } from "./env.mjs";
import { cariEntriUnderlying, ambilDeltaOi } from "./scanner-perps.mjs";

export const AMBANG_WASPADA = 0.15;
export const AMBANG_EKSTREM = 0.45;
export const BATAS_PANGGIL_MS = 30_000;
const API_DASAR = "https://api.coingecko.com/api/v3";
export const FILE_LEDGER = "ledger-snapshots.jsonl";
export const FILE_ALERT = "alert-log.json";
export const FILE_STATE = "monitor-state.json";

// Tingkat alert dari |funding %/hari|. null = di bawah ambang, tidak ada alert.
export function tentukanTingkat(fundingPersenPerHari) {
  const f = Number(fundingPersenPerHari);
  if (!Number.isFinite(f)) return null;
  const abs = Math.abs(f);
  if (abs >= AMBANG_EKSTREM) return "Ekstrem";
  if (abs >= AMBANG_WASPADA) return "Waspada";
  return null;
}

// Kunci pasangan (token|venue|symbol) dan kunci dedup alert
// (token|venue|symbol|jam_sumber|tingkat). Naik tingkat di jam_sumber yang
// sama menghasilkan kunci berbeda, jadi alert BARU (bukan duplikat).
export function kunciPasangan(baris) {
  return baris.token + "|" + baris.venue + "|" + baris.symbol;
}

export function kunciDedup({ token, venue, symbol, jamSumber, tingkat }) {
  return token + "|" + venue + "|" + symbol + "|" + jamSumber + "|" + tingkat;
}

// Jam sumber data: jam_update baris ledger (waktu update pasangan di
// CoinGecko); bila tidak ada, pakai jam_run.
export function jamSumber(baris) {
  if (baris.jam_update !== undefined && baris.jam_update !== null) return baris.jam_update;
  return baris.jam_run ?? null;
}

// Pilih baris terbaru tiap pasangan + baris sebelumnya (untuk konteks tren
// funding). Baris ledger di-append kronologis, jadi baris yang datang
// belakangan adalah yang terbaru.
export function pilihBarisTerbaru(barisSemua) {
  const peta = new Map();
  for (const baris of barisSemua) {
    if (!baris || typeof baris !== "object") continue;
    if (!baris.token || !baris.venue || !baris.symbol) continue;
    const kunci = kunciPasangan(baris);
    const lama = peta.get(kunci);
    if (!lama) {
      peta.set(kunci, { terbaru: baris, sebelumnya: null });
    } else {
      peta.set(kunci, { terbaru: baris, sebelumnya: lama.terbaru });
    }
  }
  return peta;
}

// Baca berkas JSONL (satu objek JSON per baris). Baris kosong/rusak dilewati.
// Bila berkas tidak ada, kembalikan [] (monitor tetap jalan, 0 pasangan).
export function bacaJsonl(pathFile) {
  if (!existsSync(pathFile)) return [];
  const isi = readFileSync(pathFile, "utf8");
  const hasil = [];
  for (const baris of isi.split("\n")) {
    const t = baris.trim();
    if (!t) continue;
    try {
      hasil.push(JSON.parse(t));
    } catch {
      // Baris rusak dilewati; jangan hentikan monitor.
    }
  }
  return hasil;
}

// Baca kunci dedup dari alert-log yang sudah ada (bila ada).
export function bacaKunciAlert(pathFile) {
  const kunci = new Set();
  for (const a of bacaJsonl(pathFile)) {
    if (a && a.token && a.venue && a.symbol && a.tingkat) {
      kunci.add(kunciDedup({ token: a.token, venue: a.venue, symbol: a.symbol, jamSumber: a.jam_sumber ?? null, tingkat: a.tingkat }));
    }
  }
  return kunci;
}

// Ambil JSON dari CoinGecko dengan timeout 30 detik.
async function ambilJson(url, fetchFn, headers) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(BATAS_PANGGIL_MS), headers });
  if (!res.ok) throw new Error("CoinGecko " + res.status + " untuk " + url);
  return res.json();
}

// Buat pengambil tren live dengan cache per coin: satu pasang panggilan
// /derivatives + /derivatives/underlyings per coin, dipakai ulang untuk
// tiap pasangan coin itu. Mengembalikan fungsi async (coinId, symbol) yang
// menghasilkan { deltaOi24jPersen, perubahanHarga24jPersen, sumberTren }
// atau melempar bila ada panggilan yang gagal.
export function buatPengambilTren({ fetchFn = fetch, apiDasar = API_DASAR, headers = {} } = {}) {
  const cache = new Map();
  return async (coinId, symbol) => {
    if (!cache.has(coinId)) {
      try {
        const tickers = await ambilJson(apiDasar + "/derivatives?coin_ids=" + coinId + "&contract_type=perpetual&per_page=250", fetchFn, headers);
        const unders = await ambilJson(apiDasar + "/derivatives/underlyings?ids=" + coinId, fetchFn, headers);
        const arrUnder = Array.isArray(unders) ? unders : [];
        const datum = cariEntriUnderlying(arrUnder, coinId);
        const hasil = ambilDeltaOi(datum);
        cache.set(coinId, { tickers: Array.isArray(tickers) ? tickers : [], deltaOi24jPersen: hasil.deltaOi24jPersen });
      } catch (e) {
        cache.set(coinId, { gagal: e && e.message ? e.message : String(e) });
        throw e;
      }
    }
    const data = cache.get(coinId);
    if (data.gagal) throw new Error(data.gagal);
    const ticker = data.tickers.find((t) => t && t.symbol === symbol) || null;
    const perubahan = ticker ? Number(ticker.price_percentage_change_24h) : NaN;
    const perubahanHarga24jPersen = Number.isFinite(perubahan) ? perubahan : null;
    return { deltaOi24jPersen: data.deltaOi24jPersen, perubahanHarga24jPersen, sumberTren: "CoinGecko /derivatives + /derivatives/underlyings" };
  };
}

// Jalankan monitor. Opsi:
// - fileLedger: berkas JSONL ledger yang dibaca (default ledger-snapshots.jsonl).
// - dirOut: direktori tempat alert-log.json + monitor-state.json ditulis
//   (default "."). Dipakai mode sintetis --out agar tidak menyentuh berkas asli.
// - fetchFn: fungsi fetch (default fetch global); tes dapat menyuntik stub.
// - jamRun: jam run (ISO); default waktu sekarang.
// - ambilTren: fungsi tren yang disuntik (coinId, symbol) => Promise<tren|null>.
//   Bila tidak diisi, tren live diambil lewat env.mjs + buatPengambilTren.
// - tulisState: bila false, monitor-state.json tidak ditulis (untuk tes).
export async function jalankanMonitor({
  fileLedger = FILE_LEDGER,
  dirOut = ".",
  fetchFn = fetch,
  jamRun = new Date().toISOString(),
  ambilTren = null,
  tulisState = true,
} = {}) {
  const fileAlert = join(dirOut, FILE_ALERT);
  const fileState = join(dirOut, FILE_STATE);
  const barisSemua = bacaJsonl(fileLedger);
  const peta = pilihBarisTerbaru(barisSemua);
  const pasanganDicek = peta.size;

  let fundingMaks = 0;
  let fundingMaksPasangan = null;
  for (const entri of peta.values()) {
    const f = Number(entri.terbaru.funding_persen_per_hari);
    if (Number.isFinite(f) && Math.abs(f) > Math.abs(fundingMaks)) {
      fundingMaks = f;
      fundingMaksPasangan = entri.terbaru.token + " " + entri.terbaru.symbol + " @ " + entri.terbaru.venue;
    }
  }

  const kandidat = [];
  for (const entri of peta.values()) {
    const tingkat = tentukanTingkat(entri.terbaru.funding_persen_per_hari);
    if (tingkat) kandidat.push({ baris: entri.terbaru, sebelumnya: entri.sebelumnya, tingkat });
  }

  // Pengambil tren: disuntik (tes) atau dibuat dari env.mjs (live).
  let ambilTrenAktif = ambilTren;
  let trenGagalGlobal = null;
  if (!ambilTrenAktif && kandidat.length > 0) {
    try {
      const hasilProbe = await pilihHeader({ fetchFn });
      const headers = headerOtorisasi(hasilProbe ? hasilProbe.namaHeader : undefined);
      const apiDasar = hasilProbe && hasilProbe.basisUrl ? hasilProbe.basisUrl : API_DASAR;
      ambilTrenAktif = buatPengambilTren({ fetchFn, apiDasar, headers });
    } catch (e) {
      trenGagalGlobal = e && e.message ? e.message : String(e);
      ambilTrenAktif = null;
    }
  }

  const kunciSudah = bacaKunciAlert(fileAlert);
  const alertBaru = [];
  for (const item of kandidat) {
    const baris = item.baris;
    const jamSumberNilai = jamSumber(baris);
    const kunci = kunciDedup({ token: baris.token, venue: baris.venue, symbol: baris.symbol, jamSumber: jamSumberNilai, tingkat: item.tingkat });
    if (kunciSudah.has(kunci)) continue;
    let tren = null;
    let trenError = trenGagalGlobal;
    if (ambilTrenAktif) {
      try {
        tren = await ambilTrenAktif(baris.coin, baris.symbol);
      } catch (e) {
        tren = null;
        trenError = e && e.message ? e.message : String(e);
      }
    }
    let arah = baris.arah || "tidak entry";
    let alasanArah = "tren live tidak tersedia; memakai arah dari baris ledger";
    let sumber = FILE_LEDGER;
    let konteksTren = null;
    if (tren) {
      const hasil = tentukanArah({ fundingPersenPerHari: Number(baris.funding_persen_per_hari), deltaOi24jPersen: tren.deltaOi24jPersen, perubahanHarga24jPersen: tren.perubahanHarga24jPersen });
      arah = hasil.arah;
      alasanArah = hasil.alasan_arah;
      sumber = FILE_LEDGER + " + CoinGecko /derivatives live";
      konteksTren = {
        delta_oi_24j_persen: tren.deltaOi24jPersen,
        perubahan_harga_24j_persen: tren.perubahanHarga24jPersen,
        funding_persen_per_hari_sebelumnya: item.sebelumnya ? Number(item.sebelumnya.funding_persen_per_hari) : null,
      };
    } else if (trenError) {
      sumber = FILE_LEDGER + " (tren live gagal: " + trenError + ")";
    }
    const alert = {
      jam: jamRun,
      jam_sumber: jamSumberNilai,
      coin: baris.coin,
      token: baris.token,
      venue: baris.venue,
      symbol: baris.symbol,
      funding_persen_per_hari: Number(baris.funding_persen_per_hari),
      tingkat: item.tingkat,
      arah,
      alasan_arah: alasanArah,
      konteks_tren: konteksTren,
      sumber,
      status: "belum dicek",
    };
    alertBaru.push(alert);
    kunciSudah.add(kunci);
  }

  if (alertBaru.length > 0) {
    mkdirSync(dirOut, { recursive: true });
    for (const a of alertBaru) appendFileSync(fileAlert, JSON.stringify(a) + "\n");
  }

  const pasanganAlert = kandidat.length;
  const status = pasanganAlert > 0 ? "alert" : "tenang";
  const state = {
    status,
    pasangan_dicek: pasanganDicek,
    pasangan_alert: pasanganAlert,
    funding_maks: fundingMaks,
    funding_maks_pasangan: fundingMaksPasangan,
    alert_baru: alertBaru.length,
    jam_run_terakhir: jamRun,
  };
  if (tulisState) {
    mkdirSync(dirOut, { recursive: true });
    writeFileSync(fileState, JSON.stringify(state, null, 2) + "\n");
  }
  console.log("Monitor: " + pasanganDicek + " pasangan dicek; funding maks " + fundingMaks + "; " + alertBaru.length + " alert baru; status " + status + ".");
  return {
    pasangan_dicek: pasanganDicek,
    pasangan_alert: pasanganAlert,
    funding_maks: fundingMaks,
    funding_maks_pasangan: fundingMaksPasangan,
    alert_baru: alertBaru.length,
    status,
    jam_run_terakhir: jamRun,
    alertBaru,
  };
}

async function main() {
  const args = process.argv.slice(2);
  let fileLedger = FILE_LEDGER;
  let dirOut = ".";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--file" && args[i + 1]) {
      fileLedger = args[i + 1];
      i++;
    } else if (args[i] === "--out" && args[i + 1]) {
      dirOut = args[i + 1];
      i++;
    } else if (args[i] === "--help" || args[i] === "-h") {
      console.log("Pakai: node monitor-funding.mjs [--file <ledger.jsonl>] [--out <direktori>]");
      return;
    }
  }
  const hasil = await jalankanMonitor({ fileLedger, dirOut });
  console.log("Selesai: " + hasil.pasangan_dicek + " pasangan dicek; funding maks " + hasil.funding_maks + "; " + hasil.alert_baru + " alert baru.");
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
