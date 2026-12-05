import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SALDO_AWAL_USDC,
  LEVERAGE_DEFAULT,
  hitungLikuidasi,
  hitungPnl,
  hitungPerubahanMarginFunding,
  hitungFundingPerInterval,
  intervalVenue,
  bacaState,
  bukaPosisi,
  tutupPosisi,
  terapkanFunding,
  ambilHarga,
} from "./paper-perps.mjs";

function dekat(a, b) {
  return Math.abs(a - b) < 1e-9;
}

function buatDirTes() {
  return mkdtempSync(join(tmpdir(), "paper-tes-"));
}

function barisLedger({ token = "SOL", coin = "solana", venue = "Bybit (Futures)", symbol = "SOLUSD", harga = 56.46, funding = -0.2, jamRun = "2026-12-05T01:00:00.000Z", jamUpdate = 1796430000 } = {}) {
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
  const path = join(dir, "ledger.jsonl");
  writeFileSync(path, baris.map((b) => JSON.stringify(b)).join("\n") + "\n");
  return path;
}

function tulisIntervals(dir) {
  const path = join(dir, "intervals.json");
  writeFileSync(path, JSON.stringify([
    { nama: "Binance Futures", kunci: "binance", interval_jam: 8, terverifikasi: true },
    { nama: "Bybit", kunci: "bybit", interval_jam: 8, terverifikasi: true },
    { nama: "OKX", kunci: "okx", interval_jam: 8, terverifikasi: true },
    { nama: "Hyperliquid", kunci: "hyperliquid", interval_jam: 1, terverifikasi: true },
  ]));
  return path;
}

function bacaTrades(dir) {
  const path = join(dir, "paper-trades.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

test("hitungLikuidasi: long 2x @65 -> 32,50; short 2x @65 -> 97,50 (model sederhana)", () => {
  assert.ok(dekat(hitungLikuidasi({ arah: "long", entry: 65, leverage: 2 }), 32.5));
  assert.ok(dekat(hitungLikuidasi({ arah: "short", entry: 65, leverage: 2 }), 97.5));
  assert.ok(dekat(hitungLikuidasi({ arah: "long", entry: 100, leverage: 1 }), 0));
  assert.ok(dekat(hitungLikuidasi({ arah: "short", entry: 90, leverage: 3 }), 120));
  assert.equal(hitungLikuidasi({ arah: "long", entry: 65, leverage: 0 }), null);
});

test("hitungPerubahanMarginFunding: long +0,01% memotong margin notional x 0,0001", () => {
  const perubahan = hitungPerubahanMarginFunding({ notional: 200, fundingPersen: 0.01, arah: "long" });
  assert.ok(dekat(perubahan, -200 * 0.0001));
  assert.ok(dekat(perubahan, -0.02));
});

test("hitungPerubahanMarginFunding: short 1x +0,01% MENAMBAH margin", () => {
  const perubahan = hitungPerubahanMarginFunding({ notional: 100, fundingPersen: 0.01, arah: "short" });
  assert.ok(dekat(perubahan, 100 * 0.0001));
  assert.ok(dekat(perubahan, 0.01));
});

test("hitungPnl: long 2x margin 100 @65 tutup @66 -> 200/65", () => {
  const pnl = hitungPnl({ arah: "long", notional: 200, entry: 65, hargaTutup: 66 });
  assert.ok(dekat(pnl, 200 / 65));
  const rugi = hitungPnl({ arah: "short", notional: 100, entry: 65, hargaTutup: 66 });
  assert.ok(dekat(rugi, -100 / 65));
  assert.equal(hitungPnl({ arah: "long", notional: 200, entry: 65, hargaTutup: 65 }), 0);
});

test("hitungFundingPerInterval + intervalVenue", () => {
  assert.ok(dekat(hitungFundingPerInterval({ fundingPersenPerHari: 0.24, intervalJam: 1 }), 0.01));
  assert.ok(dekat(hitungFundingPerInterval({ fundingPersenPerHari: 0.24, intervalJam: 8 }), 0.08));
  const daftar = [
    { kunci: "binance", interval_jam: 8 },
    { kunci: "bybit", interval_jam: 8 },
    { kunci: "hyperliquid", interval_jam: 1 },
  ];
  assert.equal(intervalVenue("Bybit (Futures)", daftar), 8);
  assert.equal(intervalVenue("Hyperliquid (Futures)", daftar), 1);
  assert.equal(intervalVenue("Venue Tidak Dikenal", daftar), 8);
});

test("paper: buka long 2x margin 100 @65 lalu tutup @66 -> PnL 200/65, saldo kembali + PnL", async () => {
  const dir = buatDirTes();
  try {
    const fileState = join(dir, "paper-positions.json");
    const fileTrades = join(dir, "paper-trades.jsonl");
    const fileLedger = tulisLedger(dir, [barisLedger({})]);
    assert.equal(SALDO_AWAL_USDC, 10000);
    assert.equal(LEVERAGE_DEFAULT, 2);
    const buka = await bukaPosisi({ token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "long", margin: 100, leverage: 2, harga: 65, fileLedger, fileState, fileTrades });
    assert.ok(dekat(buka.posisi.likuidasi, 32.5));
    assert.equal(buka.posisi.notional, 200);
    assert.equal(buka.saldo_usdc, 9900);
    const tutup = await tutupPosisi({ id: buka.posisi.id, harga: 66, fileLedger, fileState, fileTrades });
    assert.ok(dekat(tutup.pnl, 200 / 65));
    assert.ok(dekat(tutup.saldo_usdc, 10000 + 200 / 65));
    assert.equal(bacaState(fileState).posisi.length, 0);
    const trades = bacaTrades(dir);
    assert.equal(trades.length, 2);
    assert.ok(trades.every((t) => t.label === "uang virtual"));
    assert.equal(trades[0].aksi, "open");
    assert.equal(trades[1].aksi, "close");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("paper: buka lalu tutup di harga sama -> PnL 0, saldo kembali 10.000", async () => {
  const dir = buatDirTes();
  try {
    const fileState = join(dir, "paper-positions.json");
    const fileTrades = join(dir, "paper-trades.jsonl");
    const fileLedger = tulisLedger(dir, [barisLedger({})]);
    const buka = await bukaPosisi({ token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "long", margin: 50, leverage: 2, harga: 56.46, fileLedger, fileState, fileTrades });
    assert.equal(buka.saldo_usdc, 9950);
    const tutup = await tutupPosisi({ token: "SOL", symbol: "SOLUSD", venue: "Bybit (Futures)", harga: 56.46, fileLedger, fileState, fileTrades });
    assert.equal(tutup.pnl, 0);
    assert.equal(tutup.saldo_usdc, 10000);
    assert.equal(buka.posisi.id, tutup.posisi.id);
    assert.equal(bacaState(fileState).posisi.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("paper: leverage di luar 1x-3x dan margin melebihi saldo ditolak", async () => {
  const dir = buatDirTes();
  try {
    const fileState = join(dir, "paper-positions.json");
    const fileTrades = join(dir, "paper-trades.jsonl");
    const fileLedger = tulisLedger(dir, [barisLedger({})]);
    await assert.rejects(() => bukaPosisi({ token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "long", margin: 50, leverage: 4, harga: 56.46, fileLedger, fileState, fileTrades }), /leverage/);
    await assert.rejects(() => bukaPosisi({ token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "long", margin: 20000, leverage: 2, harga: 56.46, fileLedger, fileState, fileTrades }), /saldo/);
    await assert.rejects(() => bukaPosisi({ token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "sideways", margin: 50, leverage: 2, harga: 56.46, fileLedger, fileState, fileTrades }), /arah/);
    assert.equal(bacaState(fileState).posisi.length, 0);
    assert.equal(bacaTrades(dir).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("paper: ambilHarga dari ledger; fallback CoinGecko via stub bila tidak ada di ledger", async () => {
  const dir = buatDirTes();
  try {
    const fileLedger = tulisLedger(dir, [barisLedger({ harga: 56.46 })]);
    const dariLedger = await ambilHarga({ token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", fileLedger });
    assert.equal(dariLedger.harga, 56.46);
    assert.equal(dariLedger.sumber, "ledger-snapshots.jsonl");
    const fetchStub = async (url) => {
      assert.ok(url.includes("coin_ids=solana"));
      return { ok: true, json: async () => [{ symbol: "SOLUSDT", price: "60.5", funding_rate: 0.01 }] };
    };
    const dariCg = await ambilHarga({ token: "SOL", venue: "Binance (Futures)", symbol: "SOLUSDT", fileLedger, fetchFn: fetchStub });
    assert.equal(dariCg.harga, 60.5);
    assert.equal(dariCg.sumber, "CoinGecko /derivatives");
    await assert.rejects(() => ambilHarga({ token: "TOKEN-ANEH", venue: "Bybit (Futures)", symbol: "ANEHUSD", fileLedger }), /tidak dikenal/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("paper: funding satu interval memotong margin long dan menambah margin short", async () => {
  const dir = buatDirTes();
  try {
    const fileState = join(dir, "paper-positions.json");
    const fileTrades = join(dir, "paper-trades.jsonl");
    const fileLedger = tulisLedger(dir, [barisLedger({ funding: 0.24 })]);
    const fileIntervals = tulisIntervals(dir);
    const bukaLong = await bukaPosisi({ token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "long", margin: 100, leverage: 2, harga: 65, fileLedger, fileState, fileTrades });
    const hasil = await terapkanFunding({ fileLedger, fileIntervals, fileState, fileTrades });
    assert.equal(hasil.diterapkan, 1);
    assert.ok(dekat(hasil.hasil[0].funding_persen_per_interval, 0.08));
    assert.ok(dekat(hasil.hasil[0].perubahan_margin, -200 * 0.0008));
    assert.ok(dekat(bacaState(fileState).posisi.find((p) => p.id === bukaLong.posisi.id).margin, 100 - 0.16));
    const tutup = await tutupPosisi({ id: bukaLong.posisi.id, harga: 65, fileLedger, fileState, fileTrades });
    assert.ok(dekat(tutup.pnl, 0));
    assert.ok(dekat(tutup.saldo_usdc, 10000 - 0.16));
    const trades = bacaTrades(dir);
    assert.equal(trades.filter((t) => t.aksi === "funding").length, 1);
    assert.ok(trades.every((t) => t.label === "uang virtual"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
