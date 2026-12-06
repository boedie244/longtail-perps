import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { tentukanArah } from "./arah-perps.mjs";
import { cekHardGate, tulisDecisions, tentukanKeputusan } from "./keputusan.mjs";
import { pilihHeader, headerOtorisasi } from "./env.mjs";

// Batas waktu tiap panggilan CoinGecko: 30 detik.
export const BATAS_PANGGIL_MS = 30_000;

const API_DASAR = "https://api.coingecko.com/api/v3";

// 11 underlying. Catatan: daftar coin_ids pada penugasan hanya berisi 10 entri
// untuk 11 underlying -- AVAX tidak ada di daftar itu, jadi dipakai coin_id
// CoinGecko "avalanche-2" untuk AVAX.
export const UNDERLYINGS = [
  { simbol: "SOL", coin_id: "solana" },
  { simbol: "ZEC", coin_id: "zcash" },
  { simbol: "HYPE", coin_id: "hyperliquid" },
  { simbol: "XRP", coin_id: "ripple" },
  { simbol: "AVAX", coin_id: "avalanche-2" },
  { simbol: "BNB", coin_id: "binancecoin" },
  { simbol: "NEAR", coin_id: "near" },
  { simbol: "DOGE", coin_id: "dogecoin" },
  { simbol: "LINK", coin_id: "chainlink" },
  { simbol: "SUI", coin_id: "sui" },
  { simbol: "BCH", coin_id: "bitcoin-cash" },
];

export function muatIntervals() {
  const data = JSON.parse(readFileSync(new URL("./intervals.json", import.meta.url), "utf8"));
  return data.venues ?? [];
}

export function cariIntervalVenue(namaVenue, venues) {
  const nama = String(namaVenue ?? "").toLowerCase();
  for (const v of venues) {
    if (nama.includes(String(v.kunci).toLowerCase())) return v;
  }
  return null;
}

async function ambilJson(url, fetchFn = fetch, headers = {}, batasMs = BATAS_PANGGIL_MS) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(batasMs), headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} untuk ${url}`);
  return res.json();
}

// Kandidat nama field perubahan OI 24j pada /derivatives/underlyings
// (agregat per coin). Nama pastinya tidak bisa dipastikan tanpa run live,
// jadi dicoba berurutan dan sumber yang dipakai dicatat per pasangan.
const FIELD_DELTA_OI = [
  "open_interest_change_percentage_24h",
  "open_interest_usd_24h_change",
  "open_interest_change_24h",
  "open_interest_usd_change_24h",
  "open_interest_percentage_change_24h",
  "oi_change_24h",
];

// Basis % dihitung langsung dari harga perps (price) dan harga index (index)
// ticker yang sama: basis_pct = (price - index) / index * 100. Field basis
// mentah CoinGecko TIDAK dipakai untuk skor - field itu terbukti tidak sama
// dengan index - price (mis. DOGE-USD Hyperliquid basis_pct -1207% pada run
// 2026-12-05). Kembalikan null bila harga/index tidak valid atau index = 0.
export function hitungBasisPersen(harga, index) {
  if (harga === null || harga === undefined || index === null || index === undefined) return null;
  const h = Number(harga);
  const i = Number(index);
  if (!Number.isFinite(h) || !Number.isFinite(i) || i === 0) return null;
  return ((h - i) / i) * 100;
}

// Cari entri underlying yang id-nya sama dengan coin_id yang diproses.
// Respons /derivatives/underlyings adalah array (parameter ids diabaikan,
// mengembalikan 100 entri teratas). Kembalikan null bila tidak ada entri
// yang cocok - JANGAN pakai entri pertama sebagai fallback (itu akan
// menempelkan delta OI coin lain ke coin ini).
export function cariEntriUnderlying(arr, coinId) {
  if (!Array.isArray(arr)) return null;
  return arr.find((x) => x && x.id === coinId) ?? null;
}

export function ambilDeltaOi(datumUnderlying) {
  if (!datumUnderlying) return { deltaOi24jPersen: null, sumber_delta_oi: "tidak_tersedia" };
  for (const f of FIELD_DELTA_OI) {
    if (typeof datumUnderlying[f] === "number") {
      return { deltaOi24jPersen: datumUnderlying[f], sumber_delta_oi: f };
    }
  }
  return { deltaOi24jPersen: null, sumber_delta_oi: "tidak_tersedia" };
}

// Sub-skor 0-100 (dibatasi 100). Nilai null/absen dihitung 0.
export function hitungSubSkor({ fundingPersenPerHari, basisPersen, deltaOi24jPersen }) {
  const funding = Math.min(100, (Math.abs(fundingPersenPerHari ?? 0) / 0.45) * 100);
  const basis = Math.min(100, (Math.abs(basisPersen ?? 0) / 0.5) * 100);
  const deltaOi = Math.min(100, (Math.abs(deltaOi24jPersen ?? 0) / 25) * 100);
  return { funding, basis, delta_oi: deltaOi };
}

export function hitungSkorTotal(subSkor) {
  return (subSkor.funding + subSkor.basis + subSkor.delta_oi) / 3;
}

// Lolos bila skor >= 40 DAN |funding %/hari| >= 0,05.
export function tentukanLolos({ skorTotal, fundingPersenPerHari }) {
  return skorTotal >= 40 && Math.abs(fundingPersenPerHari) >= 0.05;
}

// Normalisasi satu entri /derivatives CoinGecko.
// - funding_rate CoinGecko adalah PERSEN per interval venue, jadi
//   funding %/hari = rate x (24 / jam_interval).
  // - basis (USD) dihitung dari price dan index ticker yang sama: basis_pct = (price - index) / index * 100. Field basis mentah TIDAK dipakai (terbukti tidak sama dengan index - price).
// - delta OI 24j diambil dari /derivatives/underlyings (agregat per coin).
export function normalisasiPasangan(entri, konteks) {
  const { intervalJam, deltaOi24jPersen, sumberDeltaOi, coinId, simbol, jamRun } = konteks;
  const venue = entri.market ?? entri.exchange ?? null;
  const pasangan = entri.symbol ?? `${simbol}PERP`;
  const fundingRate = Number(entri.funding_rate);
  if (!Number.isFinite(fundingRate)) {
    return { pasangan, venue, coin_id: coinId, simbol, dilewati: true, alasan_lewati: "funding_rate tidak tersedia" };
  }
  const fundingPersenPerHari = fundingRate * (24 / intervalJam);
  const index = Number(entri.index);
  const hargaPerps = Number(entri.price);
  const basisPersen = hitungBasisPersen(hargaPerps, index);
  // Pembanding: basis % versi field mentah (rumus lama) + selisihnya.
  const basisUsd = Number(entri.basis);
  const basisMentah = Number.isFinite(basisUsd) ? basisUsd : null;
  const basisPersenMentah =
    Number.isFinite(index) && index !== 0 && Number.isFinite(basisUsd)
      ? (-basisUsd / index) * 100
      : null;
  const selisihBasisPersen =
    basisPersen !== null && basisPersenMentah !== null
      ? Math.abs(basisPersen - basisPersenMentah)
      : null;
  // Flag bila field mentah menyimpang > 1 poin persen dari hitungan
  // price/index. Dicatat saja; run tetap jalan.
  const basisMencurigakan = selisihBasisPersen !== null && selisihBasisPersen > 1;
  const perubahanHarga24jPersen = Number(entri.price_percentage_change_24h);
  const subSkor = hitungSubSkor({ fundingPersenPerHari, basisPersen, deltaOi24jPersen });
  const skorTotal = hitungSkorTotal(subSkor);
  const lolosSkor = tentukanLolos({ skorTotal, fundingPersenPerHari });
  const jamUpdate = entri.last_traded_at ?? entri.updated_at ?? null;
  const gate = cekHardGate({ jamRun, jamUpdate, fundingPersenPerHari });
  const arah = tentukanArah({
    fundingPersenPerHari,
    deltaOi24jPersen: deltaOi24jPersen ?? 0,
    perubahanHarga24jPersen: Number.isFinite(perubahanHarga24jPersen) ? perubahanHarga24jPersen : 0,
  });
  const lolos = lolosSkor && gate.lolos;
  // "pantau": diskoring, tidak kena hard gate, tapi tidak lolos (tanpa ambang skor).
  const keputusan = tentukanKeputusan({ lolos, gateLolos: gate.lolos });
  const catatan = [];
  if (deltaOi24jPersen === null || deltaOi24jPersen === undefined) {
    catatan.push("24h OI change not available (OI change sub-score = 0)");
  }
  if (basisPersen === null) catatan.push("basis not available (basis sub-score = 0)");
  if (basisMencurigakan) catatan.push("raw basis field suspicious (differs by " + selisihBasisPersen.toFixed(2) + " percentage points from price/index calculation)");
  if (!lolosSkor) catatan.push("does not meet score/funding threshold");
  if (!gate.lolos) catatan.push(`hard gate: ${gate.alasan}`);
  return {
    pasangan,
    venue,
    coin_id: coinId,
    simbol,
    funding_rate: fundingRate,
    interval_jam: intervalJam,
    funding_persen_per_hari: fundingPersenPerHari,
    basis_persen: basisPersen,
    basis_mentah: basisMentah,
    basis_persen_mentah: basisPersenMentah,
    selisih_basis_persen: selisihBasisPersen,
    basis_mencurigakan: basisMencurigakan,
    delta_oi_24j_persen: deltaOi24jPersen ?? null,
    sumber_delta_oi: sumberDeltaOi,
    perubahan_harga_24j_persen: Number.isFinite(perubahanHarga24jPersen) ? perubahanHarga24jPersen : null,
    jam_update: jamUpdate,
    skor_total: skorTotal,
    sub_skor: subSkor,
    lolos,
    keputusan,
    gate: gate.gate,
    arah: arah.arah,
    alasan_arah: arah.alasan_arah,
    alasan: catatan.join("; "),
  };
}

// Satu run scanner. fetchFn bisa di-inject (untuk tes sintetis).
export async function jalankanScan({ fetchFn = fetch, tulisFile = true, jamRun = new Date(), batasPanggilMs = BATAS_PANGGIL_MS } = {}) {
  const venues = muatIntervals();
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
  const jamRunIso = new Date(jamRun).toISOString();
  const semuaDiskor = [];
  const pasanganDilewati = [];
  const skippedVenues = [];
  const underlyingGagal = [];
  const underlyings = [];
  let jumlahBerhasil = 0;

  for (const u of UNDERLYINGS) {
    try {
      const urlDeriv = `${apiDasar}/derivatives?coin_ids=${u.coin_id}&contract_type=perpetual&per_page=250`;
      const urlUnder = `${apiDasar}/derivatives/underlyings?ids=${u.coin_id}`;
      let derivs;
      try {
        derivs = await ambilJson(urlDeriv, fetchFn, headers, batasPanggilMs);
      } catch (e) {
        throw new Error(`gagal mengambil derivatives untuk ${u.coin_id}: ${e.message}`);
      }
      let deltaOi = null;
      let sumberDeltaOi = "tidak_tersedia";
      try {
        const unders = await ambilJson(urlUnder, fetchFn, headers, batasPanggilMs);
        const arr = Array.isArray(unders) ? unders : [];
        const datum = cariEntriUnderlying(arr, u.coin_id);
        ({ deltaOi24jPersen: deltaOi, sumber_delta_oi: sumberDeltaOi } = ambilDeltaOi(datum));
      } catch (e) {
        // Delta OI tidak tersedia; pasangan tetap diskoring dengan sub-skor delta OI = 0.
        sumberDeltaOi = "gagal_diambil";
      }
      const daftar = Array.isArray(derivs) ? derivs : [];
      let jumlahPasangan = 0;
      let jumlahLolos = 0;
      let skorTerbaik = null;
      for (const entri of daftar) {
        const venue = cariIntervalVenue(entri.market, venues);
        if (!venue) {
          skippedVenues.push({
            pasangan: entri.symbol ?? null,
            venue: entri.market ?? null,
            coin_id: u.coin_id,
            alasan: "interval venue tidak terverifikasi",
          });
          continue;
        }
        const p = normalisasiPasangan(entri, {
          intervalJam: venue.interval_jam,
          deltaOi24jPersen: deltaOi,
          sumberDeltaOi,
          coinId: u.coin_id,
          simbol: u.simbol,
          jamRun: jamRunIso,
        });
        if (p.dilewati) {
          pasanganDilewati.push(p);
          continue;
        }
        semuaDiskor.push(p);
        jumlahPasangan += 1;
        if (p.lolos) jumlahLolos += 1;
        if (skorTerbaik === null || p.skor_total > skorTerbaik) skorTerbaik = p.skor_total;
        if (tulisFile) {
          tulisDecisions({
            jam: jamRunIso,
            pasangan: p.pasangan,
            keputusan: p.keputusan,
            skor_total: p.skor_total,
            sub_skor: p.sub_skor,
            gate: p.gate,
            alasan: p.alasan,
          });
        }
      }
      underlyings.push({
        coin_id: u.coin_id,
        simbol: u.simbol,
        jumlah_pasangan: jumlahPasangan,
        jumlah_lolos: jumlahLolos,
        skor_terbaik: skorTerbaik,
        status: "ok",
      });
      jumlahBerhasil += 1;
    } catch (e) {
      underlyingGagal.push({ coin_id: u.coin_id, simbol: u.simbol, error: e.message });
      underlyings.push({
        coin_id: u.coin_id,
        simbol: u.simbol,
        jumlah_pasangan: 0,
        jumlah_lolos: 0,
        skor_terbaik: null,
        status: "gagal",
        error: e.message,
      });
    }
  }

  const lolosSemua = semuaDiskor.filter((p) => p.lolos).sort((a, b) => b.skor_total - a.skor_total);
  const top10 = lolosSemua.slice(0, 10);
  // peringkat_tertinggi: SOL dulu, lalu skor tertinggi.
  const peringkatTertinggi = [...lolosSemua].sort((a, b) => {
    const aSol = a.simbol === "SOL" ? 0 : 1;
    const bSol = b.simbol === "SOL" ? 0 : 1;
    if (aSol !== bSol) return aSol - bSol;
    return b.skor_total - a.skor_total;
  });

  const hasil = {
    jam_run: jamRunIso,
    top_10_lolos: top10,
    peringkat_tertinggi: peringkatTertinggi,
    underlyings,
    semua_diskor: semuaDiskor,
    skipped_venues: skippedVenues,
    pasangan_dilewati: pasanganDilewati,
    underlying_gagal: underlyingGagal,
    jumlah_underlying_gagal: underlyingGagal.length,
    jumlah_underlying_berhasil: jumlahBerhasil,
  };

  if (tulisFile) {
    writeFileSync("scanned-pairs.json", JSON.stringify(hasil, null, 2) + "\n", "utf8");
    writeFileSync("skipped-venues.json", JSON.stringify(skippedVenues, null, 2) + "\n", "utf8");
  }

  if (underlyingGagal.length === UNDERLYINGS.length) {
    const pesan =
      `SEMUA underlying gagal diambil (${underlyingGagal.length}/${UNDERLYINGS.length}); ` +
      "file scanned-pairs.json dan skipped-venues.json tetap ditulis dengan hasil kosong. " +
      "Periksa jaringan / kunci API CoinGecko.";
    console.error(pesan);
    return { ...hasil, error: pesan };
  }
  return hasil;
}

async function main() {
  const hasil = await jalankanScan();
  if (hasil.error) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `Selesai: ${hasil.jumlah_underlying_berhasil} underlying berhasil, ${hasil.jumlah_underlying_gagal} gagal; ` +
      `${hasil.semua_diskor.length} pasangan diskoring, ${hasil.top_10_lolos.length} lolos.`,
  );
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
