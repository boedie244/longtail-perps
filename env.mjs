// env.mjs -- baca .env (parse manual KEY=VALUE, tanpa dependensi) dan sediakan
// header otorisasi CoinGecko untuk semua panggilan API.
// Kombinasi host + header yang berhasil dipakai (nama header + host saja,
// BUKAN nilai kunci): host pro-api.coingecko.com, header x-cg-pro-api-key
// (dicek 2026-12-05; kunci ini kunci Pro).
// Probe: satu panggilan GET /derivatives?coin_ids=solana&contract_type=perpetual
// &per_page=1, urutan: (1) api.coingecko.com + x-cg-pro-api-key; (2)
// api.coingecko.com + x-cg-demo-api-key; (3) pro-api.coingecko.com +
// x-cg-pro-api-key. Langkah (3) ada karena CoinGecko mengembalikan 400 dengan
// pesan "If you are using Pro API key, please change your root URL from
// api.coingecko.com to pro-api.coingecko.com" bila kunci Pro dipakai di host
// publik. Pakai kombinasi pertama yang mengembalikan 200. Bila tidak ada yang
// mengembalikan 200, berhenti -- jangan coba header lain dan jangan ubah kunci.
// Modul monitor/paper/basis yang dibangun nanti WAJIB memakai env.mjs juga.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const DIR = dirname(fileURLToPath(import.meta.url));
const NAMA_KUNCI = "COINGECKO_API_KEY";
const HOST_PUBLIK = "https://api.coingecko.com/api/v3";
const HOST_PRO = "https://pro-api.coingecko.com/api/v3";
const JALUR_PROBE = "/derivatives?coin_ids=solana&contract_type=perpetual&per_page=1";

// Parse isi .env: satu KEY=VALUE per baris; baris kosong dan komentar (#) dilewati;
// nilai boleh dibungkus tanda kutip tunggal/ganda.
export function parseEnv(teks) {
  const hasil = {};
  for (const baris of String(teks).split("\n")) {
    const s = baris.trim();
    if (s === "" || s.startsWith("#")) continue;
    const i = s.indexOf("=");
    if (i <= 0) continue;
    const kunci = s.slice(0, i).trim();
    let nilai = s.slice(i + 1).trim();
    if (
      (nilai.startsWith('"') && nilai.endsWith('"')) ||
      (nilai.startsWith("'") && nilai.endsWith("'"))
    ) {
      nilai = nilai.slice(1, -1);
    }
    hasil[kunci] = nilai;
  }
  return hasil;
}

// Baca COINGECKO_API_KEY dari .env. Kembalikan string kunci atau null bila
// file tidak ada / kunci kosong. Nilai kunci TIDAK pernah dicetak.
export function ambilKunci(pathEnv = ".env") {
  let teks = "";
  try {
    teks = readFileSync(resolve(DIR, pathEnv), "utf8");
  } catch (e) {
    return null;
  }
  const nilai = parseEnv(teks)[NAMA_KUNCI] ?? "";
  return nilai === "" ? null : nilai;
}

async function cobaKombinasi(basisUrl, namaHeader, kunci, fetchFn) {
  const res = await fetchFn(basisUrl + JALUR_PROBE, { headers: { [namaHeader]: kunci } });
  const ok = res.ok === undefined ? res.status >= 200 && res.status < 300 : res.ok;
  return { ok, status: res.status ?? (ok ? 200 : 0) };
}

// Tentukan kombinasi host + header CoinGecko yang diterima kunci ini (probe).
// Kembalikan { namaHeader, basisUrl }, atau null bila tidak ada kunci.
// Lempar Error bila tidak ada kombinasi yang mengembalikan 200.
export async function pilihHeader({ fetchFn = fetch, pathEnv = ".env" } = {}) {
  const kunci = ambilKunci(pathEnv);
  if (!kunci) return null;
  const percobaan = [
    { basisUrl: HOST_PUBLIK, namaHeader: "x-cg-pro-api-key" },
    { basisUrl: HOST_PUBLIK, namaHeader: "x-cg-demo-api-key" },
    { basisUrl: HOST_PRO, namaHeader: "x-cg-pro-api-key" },
  ];
  const hasil = [];
  for (const p of percobaan) {
    const r = await cobaKombinasi(p.basisUrl, p.namaHeader, kunci, fetchFn);
    hasil.push(`${p.namaHeader}@${new URL(p.basisUrl).host}: ${r.status}`);
    if (r.ok) return { namaHeader: p.namaHeader, basisUrl: p.basisUrl };
  }
  throw new Error(`kedua header CoinGecko ditolak (${hasil.join(", ")})`);
}

// Bangun objek headers untuk fetch. Tanpa nama header / tanpa kunci -> {}.
export function headerOtorisasi(namaHeader, pathEnv = ".env") {
  const kunci = ambilKunci(pathEnv);
  if (!namaHeader || !kunci) return {};
  return { [namaHeader]: kunci };
}
