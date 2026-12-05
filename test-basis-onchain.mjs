// test-basis-onchain.mjs -- tes sintetis tanpa jaringan untuk basis-onchain.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hitungSpread, pilihPoolTerbesar, pilihPerpsTeratas, jalankanBasis, SOL_MINT, USDC_MINT, USDT_MINT, POOL_ORCA_LAMA } from "./basis-onchain.mjs";

function dekat(a, b) {
  return Math.abs(a - b) < 1e-9;
}

function buatDirTes() {
  return mkdtempSync(join(tmpdir(), "basis-tes-"));
}

function buatPool({ alamat, nama, baseMint, quoteMint, dex, reserve, hargaBase, hargaQuote, vol24 }) {
  return {
    id: "solana_" + alamat,
    type: "pool",
    attributes: {
      address: alamat,
      name: nama,
      base_token_price_usd: hargaBase,
      quote_token_price_usd: hargaQuote,
      reserve_in_usd: reserve,
      volume_usd: { h1: "0", h6: "0", h24: vol24 },
    },
    relationships: {
      base_token: { data: { id: "solana_" + baseMint, type: "token" } },
      quote_token: { data: { id: "solana_" + quoteMint, type: "token" } },
      dex: { data: { id: dex, type: "dex" } },
    },
  };
}

const MINT_LAIN = "Bonk11111111111111111111111111111111111111111";

test("hitungSpread: normal, spot nol, dan perps < spot", () => {
  const s1 = hitungSpread(57.07, 56.73);
  assert.ok(s1 !== null);
  assert.ok(dekat(s1.spread_persen, (57.07 - 56.73) / 56.73 * 100));
  assert.ok(dekat(s1.spread_bps, s1.spread_persen * 100));
  assert.equal(hitungSpread(57.07, 0), null);
  assert.equal(hitungSpread(57.07, null), null);
  assert.equal(hitungSpread(null, 56.73), null);
  const s2 = hitungSpread(50, 56.73);
  assert.ok(s2.spread_persen < 0);
  assert.ok(dekat(s2.spread_persen, (50 - 56.73) / 56.73 * 100));
  const s3 = hitungSpread(56.73, 56.73);
  assert.ok(dekat(s3.spread_persen, 0));
});

test("pilihPoolTerbesar: pool SOL/USDC reserve terbesar; pool non-stable diabaikan", () => {
  const orcaLama = buatPool({ alamat: POOL_ORCA_LAMA, nama: "SOL / USDC", baseMint: SOL_MINT, quoteMint: USDC_MINT, dex: "orca", reserve: "5000000", hargaBase: "56.70", hargaQuote: "1", vol24: "1000000" });
  const besar = buatPool({ alamat: "POOLBESAR1111111111111111111111111111111111", nama: "SOL / USDC", baseMint: SOL_MINT, quoteMint: USDC_MINT, dex: "raydium", reserve: "12000000", hargaBase: "56.73", hargaQuote: "1", vol24: "9000000" });
  const bonk = buatPool({ alamat: "POOLBONK11111111111111111111111111111111111", nama: "SOL / BONK", baseMint: SOL_MINT, quoteMint: MINT_LAIN, dex: "orca", reserve: "99000000", hargaBase: "56.80", hargaQuote: "0.00001", vol24: "100000" });
  const usdtQuote = buatPool({ alamat: "POOLUSDT1111111111111111111111111111111111", nama: "USDT / SOL", baseMint: USDT_MINT, quoteMint: SOL_MINT, dex: "meteora", reserve: "8000000", hargaBase: "1", hargaQuote: "56.71", vol24: "2000000" });
  const hasil = pilihPoolTerbesar([orcaLama, besar, bonk, usdtQuote]);
  assert.ok(hasil !== null);
  assert.equal(hasil.pool.alamat_pool, "POOLBESAR1111111111111111111111111111111111");
  assert.equal(hasil.pool.dex, "raydium");
  assert.equal(hasil.pool.harga_spot_usd, 56.73);
  assert.equal(hasil.pool_orca_lama.alamat_pool, POOL_ORCA_LAMA);
  assert.equal(hasil.pool_orca_lama.reserve_in_usd, 5000000);
});

test("pilihPoolTerbesar: Orca lama masih terbesar; tanpa pool stable -> null", () => {
  const orcaLama = buatPool({ alamat: POOL_ORCA_LAMA, nama: "SOL / USDC", baseMint: SOL_MINT, quoteMint: USDC_MINT, dex: "orca", reserve: "20000000", hargaBase: "56.70", hargaQuote: "1", vol24: "1000000" });
  const kecil = buatPool({ alamat: "POOLKECIL111111111111111111111111111111111", nama: "SOL / USDT", baseMint: SOL_MINT, quoteMint: USDT_MINT, dex: "raydium", reserve: "3000000", hargaBase: "56.72", hargaQuote: "1", vol24: "500000" });
  const hasil = pilihPoolTerbesar([orcaLama, kecil]);
  assert.equal(hasil.pool.alamat_pool, POOL_ORCA_LAMA);
  assert.equal(hasil.pool_orca_lama.alamat_pool, POOL_ORCA_LAMA);
  const bonk = buatPool({ alamat: "POOLBONK11111111111111111111111111111111111", nama: "SOL / BONK", baseMint: SOL_MINT, quoteMint: MINT_LAIN, dex: "orca", reserve: "99000000", hargaBase: "56.80", hargaQuote: "0.00001", vol24: "100000" });
  assert.equal(pilihPoolTerbesar([bonk]), null);
  assert.equal(pilihPoolTerbesar([]), null);
  assert.equal(pilihPoolTerbesar(null), null);
});

test("pilihPerpsTeratas: volume terbesar dari ledger; tanpa baris ledger -> null", () => {
  const scanned = { semua_diskor: [
    { coin_id: "solana", pasangan: "SOLUSDT", venue: "Binance (Futures)" },
    { coin_id: "solana", pasangan: "SOL-USD", venue: "Hyperliquid (Futures)" },
    { coin_id: "zcash", pasangan: "ZECUSDT", venue: "Binance (Futures)" },
  ] };
  const ledger = [
    { token: "SOL", venue: "Binance (Futures)", symbol: "SOLUSDT", harga: 56.73, volume_24j: 4123397503, jam_run: "2026-12-05T00:22:08.161Z" },
    { token: "SOL", venue: "Hyperliquid (Futures)", symbol: "SOL-USD", harga: 57.07, volume_24j: 652739041, jam_run: "2026-12-05T01:21:09.107Z" },
    { token: "SOL", venue: "Binance (Futures)", symbol: "SOLUSDT", harga: 56.90, volume_24j: 100, jam_run: "2026-12-05T00:00:00.000Z" },
  ];
  const hasil = pilihPerpsTeratas(scanned, ledger);
  assert.equal(hasil.pasangan, "SOLUSDT");
  assert.equal(hasil.venue, "Binance (Futures)");
  assert.equal(hasil.harga, 56.73);
  assert.equal(hasil.volume_24j, 4123397503);
  assert.equal(hasil.sumber_harga, "ledger-snapshots.jsonl");
  assert.equal(pilihPerpsTeratas(scanned, []), null);
  assert.equal(pilihPerpsTeratas({ semua_diskor: [] }, ledger), null);
});

function stubFetchUntuk({ pools, tickers = [] }) {
  return async (url) => {
    const u = String(url);
    if (u.indexOf("/onchain/") >= 0) {
      return { ok: true, status: 200, json: async () => ({ data: pools }) };
    }
    if (u.indexOf("per_page=250") >= 0) {
      return { ok: true, status: 200, json: async () => tickers };
    }
    return { ok: true, status: 200, json: async () => [{ symbol: "SOLUSDT", market: "Binance (Futures)", price: "56.73", volume_24h: 100 }] };
  };
}

test("e2e sintetis tanpa network: tulis basis-onchain.json; spread benar; skor tidak terpengaruh", async () => {
  const dir = buatDirTes();
  const scanned = { semua_diskor: [
    { coin_id: "solana", pasangan: "SOLUSDT", venue: "Binance (Futures)" },
    { coin_id: "solana", pasangan: "SOL-USD", venue: "Hyperliquid (Futures)" },
  ] };
  const fileScanned = join(dir, "scanned-pairs.json");
  const fileLedger = join(dir, "ledger-snapshots.jsonl");
  const fileOut = join(dir, "basis-onchain.json");
  writeFileSync(fileScanned, JSON.stringify(scanned));
  const barisLedger = [
    { token: "SOL", venue: "Binance (Futures)", symbol: "SOLUSDT", harga: 56.73, volume_24j: 4123397503, jam_run: "2026-12-05T00:22:08.161Z" },
    { token: "SOL", venue: "Hyperliquid (Futures)", symbol: "SOL-USD", harga: 57.07, volume_24j: 652739041, jam_run: "2026-12-05T01:21:09.107Z" },
  ];
  writeFileSync(fileLedger, barisLedger.map((b) => JSON.stringify(b)).join(String.fromCharCode(10)) + String.fromCharCode(10));
  const orcaLama = buatPool({ alamat: POOL_ORCA_LAMA, nama: "SOL / USDC", baseMint: SOL_MINT, quoteMint: USDC_MINT, dex: "orca", reserve: "5000000", hargaBase: "56.70", hargaQuote: "1", vol24: "1000000" });
  const besar = buatPool({ alamat: "POOLBESAR1111111111111111111111111111111111", nama: "SOL / USDC", baseMint: SOL_MINT, quoteMint: USDC_MINT, dex: "raydium", reserve: "12000000", hargaBase: "56.60", hargaQuote: "1", vol24: "9000000" });
  const hasil = await jalankanBasis({ fileScanned: fileScanned, fileLedger: fileLedger, fileOut: fileOut, fetchFn: stubFetchUntuk({ pools: [orcaLama, besar] }), jam: "2026-12-05T01:45:00.000Z" });
  const tertulis = JSON.parse(readFileSync(fileOut, "utf8"));
  assert.equal(tertulis.spot.harga_usd, 56.60);
  assert.equal(tertulis.spot.dex, "raydium");
  assert.equal(tertulis.spot.reserve_in_usd, 12000000);
  assert.equal(tertulis.spot.volume_24j_usd, 9000000);
  assert.equal(tertulis.perps.pasangan, "SOLUSDT");
  assert.equal(tertulis.perps.harga, 56.73);
  assert.ok(dekat(tertulis.spread_persen, (56.73 - 56.60) / 56.60 * 100));
  assert.ok(dekat(tertulis.spread_bps, tertulis.spread_persen * 100));
  assert.equal(tertulis.skor_tidak_terpengaruh, true);
  assert.equal(tertulis.pool_orca_lama_masih_terbesar, false);
  assert.equal(tertulis.pool_orca_lama_ditemukan, true);
  assert.equal(tertulis.pool_orca_lama_reserve_in_usd, 5000000);
  assert.equal(tertulis.peringatan_likuiditas, null);
  assert.equal(hasil.jam, "2026-12-05T01:45:00.000Z");
});

test("e2e sintetis: reserve kecil -> peringatan likuiditas; tanpa ledger -> fallback live", async () => {
  const dir = buatDirTes();
  const scanned = { semua_diskor: [
    { coin_id: "solana", pasangan: "SOLUSDT", venue: "Binance (Futures)" },
  ] };
  const fileScanned = join(dir, "scanned-pairs.json");
  const fileLedger = join(dir, "ledger-snapshots.jsonl");
  const fileOut = join(dir, "basis-onchain.json");
  writeFileSync(fileScanned, JSON.stringify(scanned));
  writeFileSync(fileLedger, "");
  const kecil = buatPool({ alamat: "POOLKECIL111111111111111111111111111111111", nama: "SOL / USDC", baseMint: SOL_MINT, quoteMint: USDC_MINT, dex: "orca", reserve: "500000", hargaBase: "56.60", hargaQuote: "1", vol24: "10000" });
  const tickers = [
    { symbol: "SOLUSDT", market: "Binance (Futures)", price: "56.73", volume_24h: 4123397503 },
    { symbol: "SOL-USD", market: "Hyperliquid (Futures)", price: "57.07", volume_24h: 652739041 },
  ];
  const hasil = await jalankanBasis({ fileScanned: fileScanned, fileLedger: fileLedger, fileOut: fileOut, fetchFn: stubFetchUntuk({ pools: [kecil], tickers: tickers }), jam: "2026-12-05T01:45:00.000Z" });
  assert.equal(hasil.perps.pasangan, "SOLUSDT");
  assert.equal(hasil.perps.sumber_harga, "CoinGecko /derivatives live");
  assert.equal(hasil.perps.harga, 56.73);
  assert.ok(typeof hasil.peringatan_likuiditas === "string" && hasil.peringatan_likuiditas.length > 0);
  assert.ok(dekat(hasil.spread_persen, (56.73 - 56.60) / 56.60 * 100));
});

test("run gagal: file lama tidak disentuh dan jalankanBasis melempar", async () => {
  const dir = buatDirTes();
  const scanned = { semua_diskor: [
    { coin_id: "solana", pasangan: "SOLUSDT", venue: "Binance (Futures)" },
  ] };
  const fileScanned = join(dir, "scanned-pairs.json");
  const fileLedger = join(dir, "ledger-snapshots.jsonl");
  const fileOut = join(dir, "basis-onchain.json");
  writeFileSync(fileScanned, JSON.stringify(scanned));
  writeFileSync(fileLedger, JSON.stringify({ token: "SOL", venue: "Binance (Futures)", symbol: "SOLUSDT", harga: 56.73, volume_24j: 4123397503, jam_run: "2026-12-05T00:22:08.161Z" }) + String.fromCharCode(10));
  const sentinel = JSON.stringify({ jam: "lama", penanda: "jangan-diubah" });
  writeFileSync(fileOut, sentinel);
  const fetchGagal = async (url) => {
    const u = String(url);
    if (u.indexOf("/onchain/") >= 0) return { ok: false, status: 403, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => [{ symbol: "SOLUSDT", market: "Binance (Futures)", price: "56.73", volume_24h: 100 }] };
  };
  await assert.rejects(() => jalankanBasis({ fileScanned: fileScanned, fileLedger: fileLedger, fileOut: fileOut, fetchFn: fetchGagal, jam: "2026-12-05T01:45:00.000Z" }));
  assert.equal(readFileSync(fileOut, "utf8"), sentinel);
});
