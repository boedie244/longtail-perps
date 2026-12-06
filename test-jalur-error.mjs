import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pilihHeader } from "./env.mjs";
import { jalankanScan } from "./scanner-perps.mjs";
import { jalankanLedger } from "./ledger-snapshot.mjs";
import { jalankanMonitor } from "./monitor-funding.mjs";
import { bukaPosisi, tutupPosisi } from "./paper-perps.mjs";

const NL = String.fromCharCode(10);
const JAM_RUN = new Date("2026-12-05T02:00:00.000Z");

function resOk(data) {
  return { ok: true, status: 200, json: async function () { return data; } };
}
function resErr(status) {
  return { ok: false, status: status, json: async function () { return {}; } };
}
function buatEnvTemp() {
  const dir = mkdtempSync(join(tmpdir(), "env-tes-"));
  const pathEnv = join(dir, ".env");
  writeFileSync(pathEnv, "COINGECKO_API_KEY=KUNCI-PALSU-UNTUK-TES" + NL, "utf8");
  return pathEnv;
}
function tickerSol(over) {
  const t = {
    market: "Binance (Futures)",
    symbol: "SOLUSDT",
    index_id: "SOL",
    price: "200",
    price_percentage_change_24h: 2,
    contract_type: "perpetual",
    index: 200,
    basis: -0.3,
    spread: 0.1,
    funding_rate: 0.15,
    open_interest_usd: 1000000000,
    volume_24h: 100000000,
    last_traded_at: 1796430000,
    expired_at: null,
  };
  if (over) Object.assign(t, over);
  return t;
}
function tickerZec() {
  return tickerSol({ market: "Bybit (Futures)", symbol: "ZECUSDT", index_id: "ZEC", price: "100", index: 100, funding_rate: 0.1 });
}
function underSol(deltaOi) {
  return [{ id: "solana", open_interest_change_percentage_24h: deltaOi }];
}
function underZec(deltaOi) {
  return [{ id: "zcash", open_interest_change_percentage_24h: deltaOi }];
}
function stubProbeOk(url) {
  if (url.includes("per_page=1")) return resOk([]);
  return null;
}
function barisLedger(venue, symbol) {
  return {
    jam_run: "2026-12-05T01:21:09.107Z",
    coin: "solana",
    underlying: "SOL",
    token: "SOL",
    venue: venue,
    symbol: symbol,
    funding_persen_per_hari: -0.2,
    oi_usd: 1000000000,
    basis: 0.3,
    basis_pct: -0.5,
    harga: 56.46,
    volume_24j: 33269725,
    skor_total: 50,
    sub_skor: { funding: 44, basis: 100, delta_oi: 0 },
    arah: "tidak entry",
    alasan_arah: "funding negatif, delta OI tidak positif",
    jam_update: 1796430000,
    sumber: "CoinGecko /derivatives + /derivatives/underlyings",
    sumber_delta_oi: "open_interest_change_percentage_24h",
    di_top_10_scanner: false,
  };
}

test("pilihHeader: fetch melempar -> menolak dengan error itu", async function () {
  const pathEnv = buatEnvTemp();
  const fetchLempar = async function () { throw new Error("jaringan putus"); };
  await assert.rejects(function () { return pilihHeader({ fetchFn: fetchLempar, pathEnv: pathEnv }); }, /jaringan putus/);
});

test("pilihHeader: semua HTTP 500 -> menolak dengan pesan berisi ketiga status", async function () {
  const pathEnv = buatEnvTemp();
  const fetch500 = async function () { return resErr(500); };
  let pesan = "";
  try {
    await pilihHeader({ fetchFn: fetch500, pathEnv: pathEnv });
    assert.fail("pilihHeader seharusnya menolak");
  } catch (e) {
    pesan = e.message;
  }
  assert.match(pesan, /kedua header CoinGecko ditolak/);
  assert.ok(pesan.includes("x-cg-pro-api-key"), pesan);
  assert.ok(pesan.includes("x-cg-demo-api-key"), pesan);
  assert.equal((pesan.match(/500/g) || []).length, 3);
});

test("scanner: /derivatives HTTP 500 satu coin -> coin gagal, coin lain berhasil", async function () {
  const fetchStub = async function (url) {
    const probe = stubProbeOk(url);
    if (probe) return probe;
    if (url.includes("coin_ids=solana")) return resErr(500);
    if (url.includes("coin_ids=zcash")) return resOk([tickerZec()]);
    if (url.includes("underlyings") && url.includes("zcash")) return resOk(underZec(-5));
    throw new Error("jaringan putus");
  };
  const hasil = await jalankanScan({ fetchFn: fetchStub, tulisFile: false, jamRun: JAM_RUN });
  assert.equal(hasil.jumlah_underlying_berhasil, 1);
  assert.equal(hasil.jumlah_underlying_gagal, 10);
  const gagalSol = hasil.underlying_gagal.find(function (g) { return g.coin_id === "solana"; });
  assert.ok(gagalSol, "solana harus ada di underlying_gagal");
  assert.match(gagalSol.error, /HTTP 500/);
  assert.equal(hasil.semua_diskor.length, 1);
  assert.equal(hasil.semua_diskor[0].pasangan, "ZECUSDT");
  assert.equal(hasil.semua_diskor[0].venue, "Bybit (Futures)");
});

test("scanner: /derivatives/underlyings HTTP 500 -> pasangan tetap diskoring, delta OI 0", async function () {
  const fetchStub = async function (url) {
    const probe = stubProbeOk(url);
    if (probe) return probe;
    if (url.includes("coin_ids=solana")) return resOk([tickerSol()]);
    if (url.includes("underlyings")) return resErr(500);
    throw new Error("jaringan putus");
  };
  const hasil = await jalankanScan({ fetchFn: fetchStub, tulisFile: false, jamRun: JAM_RUN });
  assert.equal(hasil.jumlah_underlying_berhasil, 1);
  assert.equal(hasil.semua_diskor.length, 1);
  const p = hasil.semua_diskor[0];
  assert.equal(p.sumber_delta_oi, "gagal_diambil");
  assert.equal(p.delta_oi_24j_persen, null);
  assert.equal(p.sub_skor.delta_oi, 0);
});

test("scanner: semua coin gagal -> resolve dengan 0 berhasil dan pesan error jelas", async function () {
  const fetchStub = async function (url) {
    const probe = stubProbeOk(url);
    if (probe) return probe;
    throw new Error("jaringan putus");
  };
  const keluaran = [];
  const errAsli = console.error;
  const logAsli = console.log;
  console.error = function () { keluaran.push(Array.from(arguments).join(" ")); };
  console.log = function () { keluaran.push(Array.from(arguments).join(" ")); };
  let hasil;
  try {
    hasil = await jalankanScan({ fetchFn: fetchStub, tulisFile: false, jamRun: JAM_RUN });
  } finally {
    console.error = errAsli;
    console.log = logAsli;
  }
  assert.equal(hasil.jumlah_underlying_berhasil, 0);
  assert.equal(hasil.jumlah_underlying_gagal, 11);
  assert.equal(hasil.semua_diskor.length, 0);
  assert.equal(hasil.underlying_gagal.length, 11);
  assert.match(hasil.underlying_gagal[0].error, /gagal mengambil derivatives/);
  assert.ok(keluaran.join(" ").includes("SEMUA underlying gagal diambil (11/11)"), keluaran.join(" "));
});

test("scanner: timeout 50ms -> coin yang menggantung tercatat gagal (abort), coin lain berhasil", async function () {
  const fetchStub = function (url, options) {
    const probe = stubProbeOk(url);
    if (probe) return Promise.resolve(probe);
    if (url.includes("coin_ids=zcash")) return Promise.resolve(resOk([tickerZec()]));
    if (url.includes("underlyings") && url.includes("zcash")) return Promise.resolve(resOk(underZec(-5)));
    return new Promise(function (resolve, reject) {
      const signal = options && options.signal;
      if (signal) {
        if (signal.aborted) { reject(signal.reason); return; }
        signal.addEventListener("abort", function () { reject(signal.reason); }, { once: true });
      }
    });
  };
  const mulai = Date.now();
  const hasil = await jalankanScan({ fetchFn: fetchStub, tulisFile: false, jamRun: JAM_RUN, batasPanggilMs: 50 });
  const lama = Date.now() - mulai;
  assert.ok(lama < 5000, "run harus selesai jauh di bawah 5 detik, nyatanya " + lama + " ms");
  assert.equal(hasil.jumlah_underlying_berhasil, 1);
  assert.equal(hasil.jumlah_underlying_gagal, 10);
  const gagalSol = hasil.underlying_gagal.find(function (g) { return g.coin_id === "solana"; });
  assert.ok(gagalSol, "solana harus ada di underlying_gagal");
  assert.match(gagalSol.error, /timed out|timeout|abort/i);
  assert.equal(hasil.semua_diskor.length, 1);
});

test("ledger: satu coin gagal -> run lanjut, coin lain tetap di-append", async function () {
  const dir = mkdtempSync(join(tmpdir(), "ledger-tes-"));
  const fileLedger = join(dir, "ledger.jsonl");
  const fileScanned = join(dir, "tidak-ada.json");
  const fetchStub = async function (url) {
    const probe = stubProbeOk(url);
    if (probe) return probe;
    if (url.includes("coin_ids=solana")) return resOk([tickerSol(), tickerSol({ market: "Bybit (Futures)", symbol: "SOLUSD" })]);
    if (url.includes("underlyings") && url.includes("solana")) return resOk(underSol(-14));
    throw new Error("jaringan putus");
  };
  await jalankanLedger({ fetchFn: fetchStub, tulisFile: true, jamRun: JAM_RUN, file: fileLedger, scannedPath: fileScanned });
  const isi = readFileSync(fileLedger, "utf8");
  const baris = isi.split(NL).filter(function (b) { return b.length > 0; }).map(function (b) { return JSON.parse(b); });
  assert.equal(baris.length, 2);
  const simbol = baris.map(function (b) { return b.symbol; }).sort();
  assert.deepEqual(simbol, ["SOLUSD", "SOLUSDT"]);
  const venue = baris.map(function (b) { return b.venue; }).sort();
  assert.deepEqual(venue, ["Binance (Futures)", "Bybit (Futures)"]);
  assert.ok(!baris.some(function (b) { return b.symbol.includes("ZEC"); }));
});

test("monitor: tren live gagal -> alert tetap keluar, konteks_tren null, arah dari ledger", async function () {
  const dir = mkdtempSync(join(tmpdir(), "monitor-tes-"));
  const fileLedger = join(dir, "ledger.jsonl");
  writeFileSync(fileLedger, JSON.stringify(barisLedger("Bybit (Futures)", "SOLUSD")) + NL, "utf8");
  const ambilTrenLempar = async function () { throw new Error("tren gagal"); };
  const fetchJanganDipanggil = function () { throw new Error("fetch tidak boleh dipanggil dalam tes ini"); };
  await jalankanMonitor({ fileLedger: fileLedger, dirOut: dir, fetchFn: fetchJanganDipanggil, jamRun: JAM_RUN, ambilTren: ambilTrenLempar });
  const isiAlert = readFileSync(join(dir, "alert-log.json"), "utf8");
  const alert = isiAlert.split(NL).filter(function (b) { return b.length > 0; }).map(function (b) { return JSON.parse(b); });
  assert.equal(alert.length, 1);
  const a = alert[0];
  assert.equal(a.tingkat, "Waspada");
  assert.equal(a.konteks_tren, null);
  assert.equal(a.arah, "tidak entry");
  assert.equal(a.status, "belum dicek");
  assert.match(a.alasan_arah, /tren live tidak tersedia/);
  assert.ok(a.sumber.includes("ledger-snapshots.jsonl"), a.sumber);
  assert.match(a.sumber, /live trend failed/);
  const state = JSON.parse(readFileSync(join(dir, "monitor-state.json"), "utf8"));
  assert.equal(state.status, "alert");
  assert.equal(state.pasangan_dicek, 1);
  assert.equal(state.pasangan_alert, 1);
});

test("basis CLI: file scanned tidak ada -> exit 1 dan file out tidak dibuat", function () {
  const dir = mkdtempSync(join(tmpdir(), "basis-cli-tes-"));
  const out = join(dir, "basis-onchain.json");
  const hasil = spawnSync(process.execPath, ["basis-onchain.mjs", "--file", join(dir, "tidak-ada.json"), "--out", out], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(hasil.status, 1);
  assert.equal(existsSync(out), false);
  assert.match((hasil.stderr || "") + (hasil.stdout || ""), /basis-onchain gagal/);
});

test("paper: tutup posisi yang tidak ada -> menolak posisi tidak ditemukan", async function () {
  const dir = mkdtempSync(join(tmpdir(), "paper-tes-"));
  const fileState = join(dir, "paper-positions.json");
  const fileTrades = join(dir, "paper-trades.jsonl");
  const fileLedger = join(dir, "ledger.jsonl");
  writeFileSync(fileLedger, JSON.stringify(barisLedger("Bybit (Futures)", "SOLUSD")) + NL, "utf8");
  await bukaPosisi({ token: "SOL", venue: "Bybit (Futures)", symbol: "SOLUSD", arah: "long", margin: 50, leverage: 2, harga: 56.46, fileLedger: fileLedger, fileState: fileState, fileTrades: fileTrades, jam: JAM_RUN });
  await assert.rejects(function () {
    return tutupPosisi({ token: "DOGE", symbol: "DOGEUSD", harga: 0.05, fileLedger: fileLedger, fileState: fileState, fileTrades: fileTrades, jam: JAM_RUN });
  }, /posisi tidak ditemukan/);
});

test("paper: tutup tanpa venue dan ada 2 posisi cocok -> menolak dan posisi tetap ada", async function () {
  const dir = mkdtempSync(join(tmpdir(), "paper-tes-"));
  const fileState = join(dir, "paper-positions.json");
  const fileTrades = join(dir, "paper-trades.jsonl");
  const fileLedger = join(dir, "ledger.jsonl");
  writeFileSync(fileLedger, JSON.stringify(barisLedger("Bybit (Futures)", "SOLUSD")) + NL + JSON.stringify(barisLedger("Binance (Futures)", "SOLUSD")) + NL, "utf8");
  const opts = { token: "SOL", symbol: "SOLUSD", arah: "long", margin: 10, leverage: 2, harga: 60, fileLedger: fileLedger, fileState: fileState, fileTrades: fileTrades, jam: JAM_RUN };
  await bukaPosisi(Object.assign({}, opts, { venue: "Bybit (Futures)" }));
  await bukaPosisi(Object.assign({}, opts, { venue: "Binance (Futures)" }));
  await assert.rejects(function () {
    return tutupPosisi({ token: "SOL", symbol: "SOLUSD", harga: 60, fileLedger: fileLedger, fileState: fileState, fileTrades: fileTrades, jam: JAM_RUN });
  }, /ada 2 posisi cocok; tutup dengan --id/);
  const state = JSON.parse(readFileSync(fileState, "utf8"));
  assert.equal(state.posisi.length, 2);
});
