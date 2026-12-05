// Tes sintetis ledger -- TANPA jaringan (fetch di-stub).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { bacaJsonLokal, jalankanLedger } from "./ledger-snapshot.mjs";

const JAM_RUN = "2026-12-05T07:00:00.000Z";

function buatDirTes() {
  const dir = mkdtempSync(join(tmpdir(), "longtail-ledger-"));
  writeFileSync(
    join(dir, "intervals.json"),
    JSON.stringify({
      venues: [
        { nama: "Binance Futures", kunci: "binance", interval_jam: 8 },
        { nama: "Hyperliquid", kunci: "hyperliquid", interval_jam: 1 },
      ],
    }),
  );
  writeFileSync(join(dir, "scanned-pairs.json"), JSON.stringify({ top_10_lolos: [] }));
  return dir;
}

function entriSol({ market = "Binance (Futures)", symbol = "SOLUSDT", fundingRate = 0.15 } = {}) {
  return {
    market,
    symbol,
    index_id: "SOL",
    price: "200",
    price_percentage_change_24h: 2,
    contract_type: "Perpetual",
    index: 200,
    basis: -0.3,
    spread: 0.1,
    funding_rate: fundingRate,
    open_interest_usd: 1000000000,
    volume_24h: 100000000,
    last_traded_at: JAM_RUN,
    expired_at: null,
  };
}

// Stub fetch: hanya SOL berhasil; coin lain gagal.
function fetchStubSol() {
  return async (url) => {
    if (url.includes("coin_ids=solana")) {
      return {
        ok: true,
        json: async () => [
          entriSol(),
          { ...entriSol(), market: "Hyperliquid", symbol: "SOL-PERP", funding_rate: 0.01 },
        ],
      };
    }
    if (url.includes("underlyings?ids=solana")) {
      return { ok: true, json: async () => [{ id: "solana", open_interest_usd_24h_change: 5 }] };
    }
    throw new Error("jaringan putus (sintetis)");
  };
}

function optsLedger(dir, file, over = {}) {
  return {
    fetchFn: fetchStubSol(),
    tulisFile: true,
    jamRun: JAM_RUN,
    file,
    intervalsPath: join(dir, "intervals.json"),
    scannedPath: join(dir, "scanned-pairs.json"),
    ...over,
  };
}

test("bacaJsonLokal: file valid dibaca", () => {
  const dir = buatDirTes();
  const data = bacaJsonLokal(join(dir, "intervals.json"));
  assert.equal(data.venues.length, 2);
  rmSync(dir, { recursive: true, force: true });
});

test("bacaJsonLokal: file hilang menyebut nama file", () => {
  assert.throws(() => bacaJsonLokal("tidak-ada.json"), /tidak-ada\.json/);
});

test("bacaJsonLokal: file rusak menyebut nama file", () => {
  const dir = mkdtempSync(join(tmpdir(), "longtail-ledger-"));
  const rusak = join(dir, "rusak.json");
  writeFileSync(rusak, "{ bukan json");
  assert.throws(() => bacaJsonLokal(rusak), /rusak\.json/);
  rmSync(dir, { recursive: true, force: true });
});

test("ledger: format baris lengkap + terbaik per venue per underlying", async () => {
  const dir = buatDirTes();
  const file = join(dir, "ledger-snapshots.jsonl");
  const hasil = await jalankanLedger(optsLedger(dir, file));
  assert.equal(hasil.jumlah_koin_berhasil, 1);
  assert.equal(hasil.baris.length, 2); // Binance + Hyperliquid (terbaik per venue)
  const baris = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(baris.length, 2);
  const b = baris.find((x) => x.venue === "Binance (Futures)");
  for (const k of [
    "jam_run", "coin", "underlying", "token", "venue", "symbol",
    "funding_persen_per_hari", "oi_usd", "basis", "basis_pct", "harga",
    "volume_24j", "skor_total", "sub_skor", "arah", "jam_update", "sumber",
  ]) {
    assert.ok(k in b, `field ${k} hilang`);
  }
  assert.equal(b.coin, "solana");
  assert.equal(b.underlying, "SOL");
  assert.equal(b.symbol, "SOLUSDT");
  assert.equal(b.oi_usd, 1000000000);
  assert.equal(b.harga, 200);
  assert.equal(b.volume_24j, 100000000);
  assert.equal(b.sumber_delta_oi, "open_interest_usd_24h_change");
  rmSync(dir, { recursive: true, force: true });
});

test("ledger: append-only, SHA256 baris awal tidak berubah sesudah run ke-2", async () => {
  const dir = buatDirTes();
  const file = join(dir, "ledger-snapshots.jsonl");
  await jalankanLedger(optsLedger(dir, file));
  const isi1 = readFileSync(file, "utf8");
  const hash1 = createHash("sha256").update(isi1).digest("hex");
  const n1 = isi1.trim().split("\n").length;
  await jalankanLedger(optsLedger(dir, file, { jamRun: "2026-12-05T08:00:00.000Z" }));
  const isi2 = readFileSync(file, "utf8");
  const baris2 = isi2.trim().split("\n");
  assert.equal(baris2.length, n1 * 2);
  const hashAwal = createHash("sha256").update(baris2.slice(0, n1).join("\n") + "\n").digest("hex");
  assert.equal(hashAwal, hash1);
  rmSync(dir, { recursive: true, force: true });
});

test("ledger: semua fetch gagal = file tidak berubah", async () => {
  const dir = buatDirTes();
  const file = join(dir, "ledger-snapshots.jsonl");
  writeFileSync(file, '{"jam_run":"awal"}\n');
  const gagal = async () => {
    throw new Error("jaringan putus (sintetis)");
  };
  const hasil = await jalankanLedger(optsLedger(dir, file, { fetchFn: gagal }));
  assert.equal(hasil.baris.length, 0);
  assert.equal(hasil.jumlah_koin_berhasil, 0);
  assert.equal(readFileSync(file, "utf8"), '{"jam_run":"awal"}\n');
  rmSync(dir, { recursive: true, force: true });
});

test("ledger: scanned-pairs.json hilang tetap jalan tanpa referensi", async () => {
  const dir = buatDirTes();
  const file = join(dir, "ledger-snapshots.jsonl");
  const hasil = await jalankanLedger(
    optsLedger(dir, file, { scannedPath: join(dir, "tidak-ada.json") }),
  );
  assert.equal(hasil.baris.length, 2);
  rmSync(dir, { recursive: true, force: true });
});
