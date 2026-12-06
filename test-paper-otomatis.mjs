import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  jalankanOtomatis,
  lolosGate,
  arahPaper,
} from "./paper-otomatis.mjs";
import { bukaPosisi } from "./paper-perps.mjs";

const JAM = "2026-12-05T07:00:00.000Z";
const JAM_25JAM_LALU = "2026-12-04T06:00:00.000Z";
const JAM_23JAM_LALU = "2026-12-04T08:00:00.000Z";

function buatDir() {
  return mkdtempSync(join(tmpdir(), "paper-otomatis-tes-"));
}

function barisLedger({
  token = "SOL",
  coin = "solana",
  venue = "Bybit (Futures)",
  symbol = "SOLUSD",
  harga = 56.46,
  funding = -0.2,
  jamRun = "2026-12-05T06:00:00.000Z",
  jamUpdate = 1796430000,
} = {}) {
  return {
    jam_run: jamRun,
    coin,
    underlying: token,
    token,
    venue,
    symbol,
    funding_persen_per_hari: funding,
    oi_usd: null,
    basis: 0.1,
    basis_pct: 0.05,
    basis_mencurigakan: false,
    selisih_basis_persen: 0.01,
    harga,
    volume_24j: 1000000,
    skor_total: 50,
    sub_skor: { funding: 44, basis: 10, delta_oi: 0 },
    arah: "tidak entry",
    jam_update: jamUpdate,
    sumber: "CoinGecko /derivatives + /derivatives/underlyings",
    sumber_delta_oi: "open_interest_change_percentage_24h",
    di_top_10_scanner: false,
  };
}

function tulisLedger(dir, baris) {
  writeFileSync(join(dir, "ledger.jsonl"), baris.map((b) => JSON.stringify(b)).join("\n") + "\n", "utf8");
}

function pasanganScan({
  token = "SOL",
  venue = "Bybit (Futures)",
  symbol = "SOLUSD",
  skor = 55,
  funding = -0.09,
  arah = "LONG",
  alasan_arah = "negative funding (-0.09%/day, |x| >= 0.05), 24h OI change up (10%), 24h price up (5%)",
} = {}) {
  return {
    pasangan: symbol,
    venue,
    coin_id: token.toLowerCase(),
    simbol: token,
    funding_rate: funding / 3,
    interval_jam: 8,
    funding_persen_per_hari: funding,
    basis_persen: 0.1,
    basis_mentah: 0.01,
    basis_persen_mentah: 0.1,
    selisih_basis_persen: 0,
    basis_mencurigakan: false,
    delta_oi_24j_persen: 10,
    sumber_delta_oi: "open_interest_change_percentage_24h",
    perubahan_harga_24j_persen: 5,
    jam_update: 1796430000,
    skor_total: skor,
    sub_skor: { funding: 20, basis: 20, delta_oi: 40 },
    keputusan: "lolos",
    gate: [],
    arah,
    alasan_arah,
    alasan: "",
  };
}

function tulisScan(dir, lolos) {
  const data = {
    jam_run: JAM,
    top_10_lolos: lolos,
    peringkat_tertinggi: [],
    underlyings: [],
    semua_diskor: [],
    skipped_venues: [],
    pasangan_dilewati: [],
    underlying_gagal: [],
    jumlah_underlying_gagal: 0,
    jumlah_underlying_berhasil: 11,
  };
  writeFileSync(join(dir, "scan.json"), JSON.stringify(data, null, 2), "utf8");
}

function tulisIntervals(dir) {
  const daftar = [
    { nama: "Binance (Futures)", kunci: "binance", interval_jam: 8, jadwal_utc: ["00:00", "08:00", "16:00"], sumber: "tes", terverifikasi: true },
    { nama: "Bybit (Futures)", kunci: "bybit", interval_jam: 8, jadwal_utc: ["00:00", "08:00", "16:00"], sumber: "tes", terverifikasi: true },
    { nama: "OKX (Futures)", kunci: "okx", interval_jam: 8, jadwal_utc: ["00:00", "08:00", "16:00"], sumber: "tes", terverifikasi: true },
    { nama: "Hyperliquid (Futures)", kunci: "hyperliquid", interval_jam: 1, jadwal_utc: "setiap jam", sumber: "tes", terverifikasi: true },
  ];
  writeFileSync(join(dir, "intervals.json"), JSON.stringify(daftar, null, 2), "utf8");
}

function fetchTolak() {
  throw new Error("network tidak boleh dipakai di tes");
}

function bacaStateTes(dir) {
  const p = join(dir, "positions.json");
  if (existsSync(p) === false) return { saldo_usdc: 10000, posisi: [], penghitung_posisi: 0 };
  return JSON.parse(readFileSync(p, "utf8"));
}

function bacaTrades(dir) {
  const p = join(dir, "trades.jsonl");
  if (existsSync(p) === false) return [];
  return readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((x) => JSON.parse(x));
}

function argDasar(dir) {
  return {
    fileScan: join(dir, "scan.json"),
    fileLedger: join(dir, "ledger.jsonl"),
    fileIntervals: join(dir, "intervals.json"),
    fileState: join(dir, "positions.json"),
    fileTrades: join(dir, "trades.jsonl"),
    fetchFn: fetchTolak,
    jam: JAM,
  };
}

async function bukaLangsung(dir, { token, venue, symbol, arah = "long", jam = JAM } = {}) {
  return bukaPosisi({
    token,
    venue,
    symbol,
    arah,
    margin: 50,
    leverage: 2,
    fileLedger: join(dir, "ledger.jsonl"),
    fileState: join(dir, "positions.json"),
    fileTrades: join(dir, "trades.jsonl"),
    fetchFn: fetchTolak,
    jam,
  });
}

describe("paper otomatis", () => {
  test("buka saat gate lolos + arah LONG", async () => {
    const dir = buatDir();
    tulisLedger(dir, [barisLedger({})]);
    tulisScan(dir, [pasanganScan({})]);
    tulisIntervals(dir);
    const hasil = await jalankanOtomatis(argDasar(dir));
    assert.equal(hasil.dibuka.length, 1);
    assert.equal(hasil.dibuka[0].arah, "long");
    assert.equal(hasil.dibuka[0].margin, 50);
    assert.equal(hasil.dibuka[0].leverage, 2);
    assert.equal(hasil.dilewati.length, 0);
    const state = bacaStateTes(dir);
    assert.equal(state.posisi.length, 1);
    assert.equal(state.posisi[0].arah, "long");
    assert.equal(state.posisi[0].margin, 50);
    assert.equal(state.saldo_usdc, 9950);
    const trades = bacaTrades(dir);
    const buka = trades.find((t) => t.aksi === "open");
    assert.ok(buka);
    assert.equal(buka.otomatis, true);
    assert.equal(buka.label, "uang virtual");
  });

  test("tidak buka saat arah tidak entry", async () => {
    const dir = buatDir();
    tulisLedger(dir, [barisLedger({})]);
    tulisScan(dir, [pasanganScan({ arah: "tidak entry", alasan_arah: "does not meet direction rule C: 24h OI change -11% not > 0" })]);
    tulisIntervals(dir);
    const hasil = await jalankanOtomatis(argDasar(dir));
    assert.equal(hasil.dibuka.length, 0);
    assert.equal(bacaStateTes(dir).posisi.length, 0);
    assert.equal(hasil.dilewati.length, 1);
    assert.match(hasil.dilewati[0].alasan, /no entry/);
    const trades = bacaTrades(dir);
    assert.equal(trades.length, 1);
    assert.equal(trades[0].aksi, "skip");
    assert.equal(trades[0].otomatis, true);
    assert.equal(trades[0].label, "uang virtual");
  });

  test("tidak buka saat gate gagal (skor rendah dan funding rendah)", async () => {
    const dir = buatDir();
    tulisLedger(dir, [
      barisLedger({}),
      barisLedger({ token: "SUI", coin: "sui", venue: "Binance (Futures)", symbol: "SUIUSD_PERP", harga: 3.5 }),
    ]);
    tulisScan(dir, [
      pasanganScan({ token: "SOL", skor: 30, funding: -0.09, arah: "LONG" }),
      pasanganScan({ token: "SUI", venue: "Binance (Futures)", symbol: "SUIUSD_PERP", skor: 55, funding: -0.03, arah: "LONG" }),
    ]);
    tulisIntervals(dir);
    const hasil = await jalankanOtomatis(argDasar(dir));
    assert.equal(hasil.dibuka.length, 0);
    assert.equal(bacaStateTes(dir).posisi.length, 0);
    assert.equal(hasil.dilewati.length, 2);
    assert.match(hasil.dilewati[0].alasan, /does not pass gate/);
    assert.match(hasil.dilewati[1].alasan, /does not pass gate/);
  });

  test("tidak buka duplikat", async () => {
    const dir = buatDir();
    tulisLedger(dir, [barisLedger({})]);
    tulisScan(dir, [pasanganScan({})]);
    tulisIntervals(dir);
    await bukaLangsung(dir, { token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "long", jam: JAM });
    const hasil = await jalankanOtomatis(argDasar(dir));
    assert.equal(hasil.dibuka.length, 0);
    assert.equal(bacaStateTes(dir).posisi.length, 1);
    assert.equal(hasil.dilewati.length, 1);
    assert.match(hasil.dilewati[0].alasan, /already open/);
    const trades = bacaTrades(dir);
    assert.equal(trades.filter((t) => t.aksi === "open").length, 1);
  });

  test("tidak buka saat sudah 3 posisi", async () => {
    const dir = buatDir();
    tulisLedger(dir, [
      barisLedger({}),
      barisLedger({ token: "SUI", coin: "sui", venue: "Binance (Futures)", symbol: "SUIUSD_PERP", harga: 3.5 }),
      barisLedger({ token: "DOGE", coin: "dogecoin", venue: "Hyperliquid (Futures)", symbol: "DOGE-USD", harga: 0.2 }),
      barisLedger({ token: "NEAR", coin: "near", venue: "Binance (Futures)", symbol: "NEARUSDT", harga: 2.5 }),
    ]);
    tulisScan(dir, [pasanganScan({ token: "NEAR", venue: "Binance (Futures)", symbol: "NEARUSDT", skor: 50, funding: 0.08, arah: "SHORT", alasan_arah: "positive funding (0.08%/day, |x| >= 0.05), 24h OI change up (10%), 24h price down (-5%)" })]);
    tulisIntervals(dir);
    await bukaLangsung(dir, { token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "long", jam: JAM });
    await bukaLangsung(dir, { token: "SUI", venue: "Binance (Futures)", symbol: "SUIUSD_PERP", arah: "long", jam: JAM });
    await bukaLangsung(dir, { token: "DOGE", venue: "Hyperliquid (Futures)", symbol: "DOGE-USD", arah: "short", jam: JAM });
    const hasil = await jalankanOtomatis(argDasar(dir));
    assert.equal(hasil.dibuka.length, 0);
    assert.equal(bacaStateTes(dir).posisi.length, 3);
    assert.equal(hasil.dilewati.length, 1);
    assert.match(hasil.dilewati[0].alasan, /max 3 open positions/);
  });

  test("tutup saat umur >= 24 jam (funding diterapkan dulu)", async () => {
    const dir = buatDir();
    tulisLedger(dir, [barisLedger({ funding: -0.2 })]);
    tulisScan(dir, []);
    tulisIntervals(dir);
    await bukaLangsung(dir, { token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "long", jam: JAM_25JAM_LALU });
    const hasil = await jalankanOtomatis(argDasar(dir));
    assert.equal(hasil.ditutup.length, 1);
    assert.equal(hasil.ditutup[0].pnl, 0);
    assert.equal(bacaStateTes(dir).posisi.length, 0);
    const trades = bacaTrades(dir);
    const funding = trades.filter((t) => t.aksi === "funding");
    assert.equal(funding.length, 1);
    assert.equal(funding[0].otomatis, true);
    const tutup = trades.find((t) => t.aksi === "close");
    assert.ok(tutup);
    assert.equal(tutup.otomatis, true);
    assert.equal(tutup.label, "uang virtual");
    const state = bacaStateTes(dir);
    assert.ok(Math.abs(state.saldo_usdc - 10000.066666666667) < 0.001);
  });

  test("tidak tutup saat umur < 24 jam", async () => {
    const dir = buatDir();
    tulisLedger(dir, [barisLedger({})]);
    tulisScan(dir, []);
    tulisIntervals(dir);
    await bukaLangsung(dir, { token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "long", jam: JAM_23JAM_LALU });
    const hasil = await jalankanOtomatis(argDasar(dir));
    assert.equal(hasil.ditutup.length, 0);
    assert.equal(bacaStateTes(dir).posisi.length, 1);
    const trades = bacaTrades(dir);
    assert.equal(trades.filter((t) => t.aksi === "close").length, 0);
  });

  test("run 2x tidak duplikat", async () => {
    const dir = buatDir();
    tulisLedger(dir, [barisLedger({})]);
    tulisScan(dir, [pasanganScan({})]);
    tulisIntervals(dir);
    const hasil1 = await jalankanOtomatis(argDasar(dir));
    const hasil2 = await jalankanOtomatis(argDasar(dir));
    assert.equal(hasil1.dibuka.length, 1);
    assert.equal(hasil2.dibuka.length, 0);
    assert.equal(hasil2.dilewati.length, 1);
    assert.equal(bacaStateTes(dir).posisi.length, 1);
    const trades = bacaTrades(dir);
    assert.equal(trades.filter((t) => t.aksi === "open").length, 1);
  });

  test("helper lolosGate + arahPaper", () => {
    assert.equal(lolosGate({ skor_total: 40, funding_persen_per_hari: 0.05 }), true);
    assert.equal(lolosGate({ skor_total: 40, funding_persen_per_hari: -0.05 }), true);
    assert.equal(lolosGate({ skor_total: 39.99, funding_persen_per_hari: 0.05 }), false);
    assert.equal(lolosGate({ skor_total: 40, funding_persen_per_hari: 0.049 }), false);
    assert.equal(lolosGate({ skor_total: 40, funding_persen_per_hari: -0.049 }), false);
    assert.equal(lolosGate({ skor_total: "xx", funding_persen_per_hari: 0.05 }), false);
    assert.equal(arahPaper("LONG"), "long");
    assert.equal(arahPaper("SHORT"), "short");
    assert.equal(arahPaper("tidak entry"), null);
    assert.equal(arahPaper("LONG "), null);
  });
});
