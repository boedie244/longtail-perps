import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import {
  AMBANG_WASPADA,
  AMBANG_EKSTREM,
  tentukanTingkat,
  pilihBarisTerbaru,
  jalankanMonitor,
  buatKonteksSpread,
  teksKonteksSpread,
  hitungSelisihMenit,
  bacaBasis,
  AMBANG_PERPS_BASI_MENIT,
  DEFINISI_DIVERGENSI,
} from "./monitor-funding.mjs";

const DIR_KERJA = dirname(fileURLToPath(import.meta.url));

// Satu baris ledger sintetis (meniru baris ledger-snapshots.jsonl).
function barisLedger({ token = "SOL", coin = "solana", venue = "Binance (Futures)", symbol = "SOLUSDT", funding = 0.2, jamUpdate = 1796430000, jamRun = "2026-12-05T01:00:00.000Z", arah = "tidak entry" } = {}) {
  return {
    jam_run: jamRun,
    coin,
    underlying: token,
    token,
    venue,
    symbol,
    funding_persen_per_hari: funding,
    oi_usd: 1000000,
    basis: 0.1,
    basis_pct: 0.05,
    basis_mencurigakan: false,
    selisih_basis_persen: 0.01,
    harga: 100,
    volume_24j: 1000000,
    skor_total: 50,
    sub_skor: { funding: 44, basis: 10, delta_oi: 0 },
    arah,
    jam_update: jamUpdate,
    sumber: "CoinGecko /derivatives + /derivatives/underlyings",
    sumber_delta_oi: "open_interest_change_percentage_24h",
    di_top_10_scanner: false,
  };
}

function buatDirTes() {
  return mkdtempSync(join(tmpdir(), "monitor-tes-"));
}

function tulisLedger(dir, baris) {
  const path = join(dir, "ledger.jsonl");
  writeFileSync(path, baris.map((b) => JSON.stringify(b)).join("\n") + "\n");
  return path;
}

function bacaAlert(dir) {
  const path = join(dir, "alert-log.json");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

function bacaState(dir) {
  const path = join(dir, "monitor-state.json");
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

// Stub tren yang selalu gagal (mensimulasikan tren live tidak tersedia):
// alert tetap keluar dengan konteks tren null dan arah dari baris ledger.
async function trenGagal() {
  throw new Error("jaringan putus (sintetis)");
}

// Stub tren: delta OI + perubahan harga 24j yang disuntik, agar arah
// LONG/SHORT dari tentukanArah dapat diuji tanpa jaringan.
function trenStub(deltaOi, harga) {
  return async () => ({ deltaOi24jPersen: deltaOi, perubahanHarga24jPersen: harga, sumberTren: "stub (sintetis)" });
}

test("tentukanTingkat: ambang Waspada 0,15 dan Ekstrem 0,45", () => {
  assert.equal(AMBANG_WASPADA, 0.15);
  assert.equal(AMBANG_EKSTREM, 0.45);
  assert.equal(tentukanTingkat(0.5), "Ekstrem");
  assert.equal(tentukanTingkat(-0.5), "Ekstrem");
  assert.equal(tentukanTingkat(0.45), "Ekstrem");
  assert.equal(tentukanTingkat(0.2), "Waspada");
  assert.equal(tentukanTingkat(-0.2), "Waspada");
  assert.equal(tentukanTingkat(0.15), "Waspada");
  assert.equal(tentukanTingkat(-0.05), null);
  assert.equal(tentukanTingkat(0), null);
  assert.equal(tentukanTingkat(NaN), null);
  assert.equal(tentukanTingkat(undefined), null);
});

test("monitor: +0,50 %/hari -> alert Ekstrem", async () => {
  const dir = buatDirTes();
  try {
    const fileLedger = tulisLedger(dir, [barisLedger({ funding: 0.5 })]);
    const hasil = await jalankanMonitor({ fileLedger, dirOut: dir, ambilTren: trenGagal });
    assert.equal(hasil.pasangan_dicek, 1);
    assert.equal(hasil.alert_baru, 1);
    assert.equal(hasil.status, "alert");
    const alert = bacaAlert(dir);
    assert.equal(alert.length, 1);
    assert.equal(alert[0].tingkat, "Ekstrem");
    assert.equal(alert[0].funding_persen_per_hari, 0.5);
    assert.equal(alert[0].token, "SOL");
    assert.equal(alert[0].symbol, "SOLUSDT");
    assert.equal(alert[0].status, "belum dicek");
    assert.equal(alert[0].konteks_tren, null);
    assert.ok(alert[0].sumber.includes("live trend failed"));
    const state = bacaState(dir);
    assert.equal(state.status, "alert");
    assert.equal(state.pasangan_dicek, 1);
    assert.equal(state.funding_maks, 0.5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("monitor: +0,20 %/hari -> alert Waspada", async () => {
  const dir = buatDirTes();
  try {
    const fileLedger = tulisLedger(dir, [barisLedger({ funding: 0.2 })]);
    const hasil = await jalankanMonitor({ fileLedger, dirOut: dir, ambilTren: trenGagal });
    assert.equal(hasil.alert_baru, 1);
    const alert = bacaAlert(dir);
    assert.equal(alert[0].tingkat, "Waspada");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("monitor: -0,05 %/hari -> tidak ada alert", async () => {
  const dir = buatDirTes();
  try {
    const fileLedger = tulisLedger(dir, [barisLedger({ funding: -0.05 })]);
    const hasil = await jalankanMonitor({ fileLedger, dirOut: dir, ambilTren: trenGagal });
    assert.equal(hasil.alert_baru, 0);
    assert.equal(hasil.status, "tenang");
    assert.equal(bacaAlert(dir).length, 0);
    const state = bacaState(dir);
    assert.equal(state.status, "tenang");
    assert.equal(state.pasangan_dicek, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("monitor: dedup - run kedua pada data sama tidak menambah alert", async () => {
  const dir = buatDirTes();
  try {
    const fileLedger = tulisLedger(dir, [barisLedger({ funding: 0.2 })]);
    const r1 = await jalankanMonitor({ fileLedger, dirOut: dir, ambilTren: trenGagal });
    assert.equal(r1.alert_baru, 1);
    const r2 = await jalankanMonitor({ fileLedger, dirOut: dir, ambilTren: trenGagal });
    assert.equal(r2.alert_baru, 0);
    assert.equal(bacaAlert(dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("monitor: naik tingkat Waspada -> Ekstrem di jam_sumber sama = alert baru", async () => {
  const dir = buatDirTes();
  try {
    const fileLedger1 = tulisLedger(dir, [barisLedger({ funding: 0.2, jamUpdate: 1796430000 })]);
    const r1 = await jalankanMonitor({ fileLedger: fileLedger1, dirOut: dir, ambilTren: trenGagal });
    assert.equal(r1.alert_baru, 1);
    assert.equal(bacaAlert(dir)[0].tingkat, "Waspada");
    const fileLedger2 = tulisLedger(dir, [barisLedger({ funding: 0.5, jamUpdate: 1796430000 })]);
    const r2 = await jalankanMonitor({ fileLedger: fileLedger2, dirOut: dir, ambilTren: trenGagal });
    assert.equal(r2.alert_baru, 1);
    const alert = bacaAlert(dir);
    assert.equal(alert.length, 2);
    assert.equal(alert[1].tingkat, "Ekstrem");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("monitor: arah LONG dari tentukanArah terbawa ke alert", async () => {
  const dir = buatDirTes();
  try {
    const fileLedger = tulisLedger(dir, [barisLedger({ funding: -0.2, arah: "tidak entry" })]);
    const hasil = await jalankanMonitor({ fileLedger, dirOut: dir, ambilTren: trenStub(5, 2) });
    assert.equal(hasil.alert_baru, 1);
    const alert = bacaAlert(dir);
    assert.equal(alert[0].arah, "LONG");
    assert.ok(alert[0].alasan_arah.length > 0);
    assert.equal(alert[0].konteks_tren.delta_oi_24j_persen, 5);
    assert.equal(alert[0].konteks_tren.perubahan_harga_24j_persen, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("monitor: arah SHORT dari tentukanArah terbawa ke alert", async () => {
  const dir = buatDirTes();
  try {
    const fileLedger = tulisLedger(dir, [barisLedger({ funding: 0.2, arah: "tidak entry" })]);
    const hasil = await jalankanMonitor({ fileLedger, dirOut: dir, ambilTren: trenStub(5, -2) });
    assert.equal(hasil.alert_baru, 1);
    const alert = bacaAlert(dir);
    assert.equal(alert[0].arah, "SHORT");
    assert.ok(alert[0].alasan_arah.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("monitor: pilihBarisTerbaru mengambil baris terbaru + sebelumnya", () => {
  const lama = barisLedger({ funding: 0.1, jamRun: "2026-12-05T00:00:00.000Z" });
  const baru = barisLedger({ funding: 0.3, jamRun: "2026-12-05T01:00:00.000Z" });
  const peta = pilihBarisTerbaru([lama, baru]);
  assert.equal(peta.size, 1);
  const entri = peta.get("SOL|Binance (Futures)|SOLUSDT");
  assert.equal(entri.terbaru.funding_persen_per_hari, 0.3);
  assert.equal(entri.sebelumnya.funding_persen_per_hari, 0.1);
});

test("monitor: mode sintetis --file + --out lewat CLI tidak menyentuh berkas asli", () => {
  const dir = buatDirTes();
  try {
    const fileLedger = tulisLedger(dir, [barisLedger({ funding: 0.1 })]);
    const outDir = join(dir, "keluaran");
    execFileSync("node", ["monitor-funding.mjs", "--file", fileLedger, "--out", outDir], { cwd: DIR_KERJA, encoding: "utf8" });
    const state = bacaState(outDir);
    assert.equal(state.status, "tenang");
    assert.equal(state.pasangan_dicek, 1);
    assert.equal(existsSync(join(outDir, "alert-log.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Opsi 4: konteks spread SOL di alert ----

function basisSintetis({ spread = 1.078, jamSpot = "2026-12-05T03:12:34.930Z", jamPerps = "2026-12-05T00:22:08.161Z", hargaSpot = 56.125, hargaPerps = 56.73 } = {}) {
  return {
    jam: jamSpot,
    spot: { harga_usd: hargaSpot, jam: jamSpot, pool: "SOL / USDC", dex: "orca", alamat_pool: "Cz fq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", reserve_in_usd: 13279474, volume_24j_usd: 236833204 },
    perps: { harga: hargaPerps, pasangan: "SOLUSDT", venue: "Binance (Futures)", volume_24j: 4123397503, jam_run: jamPerps },
    spread_persen: spread,
    spread_bps: spread * 100,
    skor_tidak_terpengaruh: true,
  };
}

function tulisBasis(dir, basis) {
  writeFileSync(join(dir, "basis-onchain.json"), JSON.stringify(basis, null, 2) + "\n");
}

test("konteks spread: alert membawa spread_pct/bps, kedua harga, kedua jam, umur menit, perps basi berlabel", async () => {
  const dir = buatDirTes();
  const fileLedger = join(dir, "ledger-snapshots.jsonl");
  writeFileSync(fileLedger, JSON.stringify(barisLedger({ funding: 0.2 })) + "\n");
  tulisBasis(dir, basisSintetis());
  await jalankanMonitor({ fileLedger, dirOut: dir, ambilTren: trenGagal, fileBasis: join(dir, "basis-onchain.json") });
  const alert = bacaAlert(dir);
  assert.equal(alert.length, 1);
  const ks = alert[0].konteks_spread;
  assert.ok(ks, "konteks_spread harus ada");
  assert.equal(ks.spread_pct, 1.078);
  assert.ok(Math.abs(ks.spread_bps - 107.8) < 1e-9);
  assert.equal(ks.harga_spot, 56.125);
  assert.equal(ks.harga_perps, 56.73);
  assert.equal(ks.jam_spot, "2026-12-05T03:12:34.930Z");
  assert.equal(ks.jam_perps, "2026-12-05T00:22:08.161Z");
  assert.equal(ks.selisih_waktu_menit, 170.4);
  assert.equal(ks.perps_basi, true);
  assert.match(ks.definisi, /Divergence/);
  assert.match(ks.definisi, /no threshold/);
  assert.match(ks.teks, /Warning/);
  assert.match(ks.teks, /above/);
  assert.match(ks.teks, /could slip/);
  assert.match(ks.teks, /2026-12-05 03:12:34 UTC/);
  assert.match(ks.teks, /2026-12-05 00:22:08 UTC/);
  assert.match(ks.teks, /170 minutes/);
  assert.match(ks.teks, /may have moved/);
});

test("konteks spread: perps segar (selisih 10 menit) -> perps_basi false, teks tanpa label basi", async () => {
  const dir = buatDirTes();
  const fileLedger = join(dir, "ledger-snapshots.jsonl");
  writeFileSync(fileLedger, JSON.stringify(barisLedger({ funding: 0.2 })) + "\n");
  tulisBasis(dir, basisSintetis({ spread: -0.5, jamPerps: "2026-12-05T03:02:34.930Z", hargaPerps: 55.9 }));
  await jalankanMonitor({ fileLedger, dirOut: dir, ambilTren: trenGagal, fileBasis: join(dir, "basis-onchain.json") });
  const alert = bacaAlert(dir);
  assert.equal(alert.length, 1);
  const ks = alert[0].konteks_spread;
  assert.ok(ks);
  assert.equal(ks.selisih_waktu_menit, 10);
  assert.equal(ks.perps_basi, false);
  assert.match(ks.teks, /below/);
  assert.match(ks.teks, /Warning/);
  assert.doesNotMatch(ks.teks, /may have moved/);
});

test("konteks spread: tanpa file basis -> alert tetap jalan, konteks_spread null", async () => {
  const dir = buatDirTes();
  const fileLedger = join(dir, "ledger-snapshots.jsonl");
  writeFileSync(fileLedger, JSON.stringify(barisLedger({ funding: 0.2 })) + "\n");
  await jalankanMonitor({ fileLedger, dirOut: dir, ambilTren: trenGagal, fileBasis: join(dir, "basis-tidak-ada.json") });
  const alert = bacaAlert(dir);
  assert.equal(alert.length, 1);
  assert.equal(alert[0].konteks_spread, null);
});

test("buatKonteksSpread: data tidak lengkap -> null; bacaBasis: file hilang/rusak -> null", () => {
  assert.equal(buatKonteksSpread(null), null);
  assert.equal(buatKonteksSpread({}), null);
  assert.equal(buatKonteksSpread({ spread_persen: 1 }), null);
  const dir = buatDirTes();
  assert.equal(bacaBasis(join(dir, "tidak-ada.json")), null);
  const fileRusak = join(dir, "basis-rusak.json");
  writeFileSync(fileRusak, "{ bukan json");
  assert.equal(bacaBasis(fileRusak), null);
  assert.equal(AMBANG_PERPS_BASI_MENIT, 60);
  assert.match(DEFINISI_DIVERGENSI, /Divergence/);
});

test("hitungSelisihMenit: 170 menit; jam tidak bisa dibaca -> null; teksKonteksSpread: null -> null", () => {
  assert.ok(Math.abs(hitungSelisihMenit("2026-12-05T03:12:34.930Z", "2026-12-05T00:22:08.161Z") - 170.44615) < 1e-6);
  assert.equal(hitungSelisihMenit("bukan jam", "2026-12-05T00:22:08.161Z"), null);
  assert.equal(hitungSelisihMenit("2026-12-05T03:12:34.930Z", null), null);
  assert.equal(teksKonteksSpread(null), null);
});
