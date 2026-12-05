// Tes sintetis scanner — TANPA jaringan (fetch di-stub).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tentukanArah } from "./arah-perps.mjs";
import { keMs, cekHardGate, tulisDecisions } from "./keputusan.mjs";
import {
  hitungBasisPersen,
  cariEntriUnderlying,
  ambilDeltaOi,
  hitungSubSkor,
  hitungSkorTotal,
  tentukanLolos,
  normalisasiPasangan,
  jalankanScan,
  UNDERLYINGS,
} from "./scanner-perps.mjs";

const JAM_RUN = "2026-12-05T07:00:00.000Z";

function entriSol({ fundingRate = 0.15, basis = -0.3, index = 200, harga24j = 2, jamUpdate = JAM_RUN } = {}) {
  return {
    market: "Binance (Futures)",
    symbol: "SOLUSDT",
    index_id: "SOL",
    price: String(index - basis), // price diturunkan dari index dan basis agar basis_pct baru konsisten dengan nilai tes lama
    price_percentage_change_24h: harga24j,
    contract_type: "Perpetual",
    index,
    basis,
    spread: 0.1,
    funding_rate: fundingRate,
    open_interest_usd: 1000000000,
    volume_24h: 100000000,
    last_traded_at: jamUpdate,
    expired_at: null,
  };
}

function konteks(over = {}) {
  return {
    intervalJam: 8,
    deltaOi24jPersen: 7.5,
    sumberDeltaOi: "open_interest_usd_24h_change",
    coinId: "solana",
    simbol: "SOL",
    jamRun: JAM_RUN,
    ...over,
  };
}

test("skor funding: 0,45 -> 100; 0,225 -> 50", () => {
  assert.equal(hitungSubSkor({ fundingPersenPerHari: 0.45, basisPersen: 0, deltaOi24jPersen: 0 }).funding, 100);
  assert.equal(hitungSubSkor({ fundingPersenPerHari: 0.225, basisPersen: 0, deltaOi24jPersen: 0 }).funding, 50);
});

test("skor basis: 0,5 -> 100; 0,25 -> 50", () => {
  assert.equal(hitungSubSkor({ fundingPersenPerHari: 0, basisPersen: 0.5, deltaOi24jPersen: 0 }).basis, 100);
  assert.equal(hitungSubSkor({ fundingPersenPerHari: 0, basisPersen: 0.25, deltaOi24jPersen: 0 }).basis, 50);
});

test("skor delta OI: 25 -> 100; 12,5 -> 50", () => {
  assert.equal(hitungSubSkor({ fundingPersenPerHari: 0, basisPersen: 0, deltaOi24jPersen: 25 }).delta_oi, 100);
  assert.equal(hitungSubSkor({ fundingPersenPerHari: 0, basisPersen: 0, deltaOi24jPersen: 12.5 }).delta_oi, 50);
});

test("gate: skor 53,33 lolos", () => {
  const p = normalisasiPasangan(entriSol(), konteks());
  assert.ok(Math.abs(p.skor_total - 53.333333333333336) < 0.0001);
  assert.ok(Math.abs(p.sub_skor.funding - 100) < 1e-9);
  assert.ok(Math.abs(p.sub_skor.basis - 30) < 1e-9); // basis baru dari price/index: 30 + noise float ~1e-14
  assert.equal(p.sub_skor.delta_oi, 30);
  assert.equal(p.lolos, true);
  assert.equal(p.keputusan, "lolos");
});

test("gate: skor 39,78 tidak lolos", () => {
  const p = normalisasiPasangan(
    entriSol({ fundingRate: 0.09, basis: -0.4 }),
    konteks({ deltaOi24jPersen: 4.835 }),
  );
  assert.ok(Math.abs(p.skor_total - 39.78) < 0.01);
  assert.equal(p.lolos, false);
  assert.equal(p.keputusan, "pantau"); // skor di bawah 40, tanpa hard gate -> pantau (tanpa ambang skor)
});

test("batas gate: funding tepat 0,05 lolos; 0,03 tidak lolos", () => {
  assert.equal(tentukanLolos({ skorTotal: 70.37, fundingPersenPerHari: 0.05 }), true);
  assert.equal(tentukanLolos({ skorTotal: 68.89, fundingPersenPerHari: 0.03 }), false);
  assert.equal(tentukanLolos({ skorTotal: 39.78, fundingPersenPerHari: 0.27 }), false);
  assert.equal(tentukanLolos({ skorTotal: 53.33, fundingPersenPerHari: 0.45 }), true);
});

test("arah C: LONG", () => {
  const r = tentukanArah({ fundingPersenPerHari: -0.1, deltaOi24jPersen: 5, perubahanHarga24jPersen: 2 });
  assert.equal(r.arah, "LONG");
  assert.ok(r.alasan_arah.length > 0);
});

test("arah C: SHORT", () => {
  const r = tentukanArah({ fundingPersenPerHari: 0.1, deltaOi24jPersen: 5, perubahanHarga24jPersen: -2 });
  assert.equal(r.arah, "SHORT");
  assert.ok(r.alasan_arah.length > 0);
});

test("arah C: tidak sepakat -> tidak entry", () => {
  const r = tentukanArah({ fundingPersenPerHari: -0.1, deltaOi24jPersen: 5, perubahanHarga24jPersen: -2 });
  assert.equal(r.arah, "tidak entry");
});

test("arah C: di bawah ambang -> tidak entry", () => {
  const r = tentukanArah({ fundingPersenPerHari: -0.03, deltaOi24jPersen: 5, perubahanHarga24jPersen: 2 });
  assert.equal(r.arah, "tidak entry");
});

test("normalisasi: funding %/hari pakai interval venue; basis_pct = (price-index)/index*100", () => {
  const p1 = normalisasiPasangan(
    entriSol({ fundingRate: 0.01, basis: 0.5, index: 200 }),
    konteks({ intervalJam: 1, deltaOi24jPersen: 0 }),
  );
  assert.ok(Math.abs(p1.funding_persen_per_hari - 0.24) < 1e-9); // 0,01 x 24/1
  assert.equal(p1.basis_persen, -0.25); // (199,5-200)/200*100; price = index - basis
  const p8 = normalisasiPasangan(entriSol({ fundingRate: 0.01 }), konteks({ deltaOi24jPersen: 0 }));
  assert.ok(Math.abs(p8.funding_persen_per_hari - 0.03) < 1e-9); // 0,01 x 24/8
});

test("1 coin gagal tidak menghentikan run coin lain", async () => {
  const fetchStub = async (url) => {
    if (url.includes("coin_ids=solana")) {
      return { ok: true, json: async () => [entriSol({ fundingRate: 0.08, basis: -0.2, harga24j: 2 })] };
    }
    if (url.includes("underlyings?ids=solana")) {
      return { ok: true, json: async () => [{ id: "solana", open_interest_usd_24h_change: 5 }] };
    }
    throw new Error("jaringan putus (sintetis)");
  };
  const hasil = await jalankanScan({ fetchFn: fetchStub, tulisFile: false, jamRun: JAM_RUN });
  assert.equal(hasil.jumlah_underlying_berhasil, 1);
  assert.equal(hasil.jumlah_underlying_gagal, UNDERLYINGS.length - 1);
  assert.equal(hasil.semua_diskor.length, 1);
  assert.equal(hasil.semua_diskor[0].pasangan, "SOLUSDT");
  assert.ok(hasil.underlying_gagal.some((g) => g.coin_id === "zcash"));
});

test("venue tanpa interval terverifikasi masuk skipped_venues", async () => {
  const fetchStub = async (url) => {
    if (url.includes("coin_ids=solana")) {
      return {
        ok: true,
        json: async () => [entriSol(), { ...entriSol(), market: "dYdX", symbol: "SOL-USD" }],
      };
    }
    if (url.includes("underlyings?ids=solana")) {
      return { ok: true, json: async () => [{ id: "solana", open_interest_usd_24h_change: 5 }] };
    }
    throw new Error("jaringan putus (sintetis)");
  };
  const hasil = await jalankanScan({ fetchFn: fetchStub, tulisFile: false, jamRun: JAM_RUN });
  assert.equal(hasil.skipped_venues.length, 1);
  assert.equal(hasil.skipped_venues[0].venue, "dYdX");
  assert.equal(hasil.semua_diskor.length, 1);
});

test("hard gate data_basi: jam_update > 24 jam dan tidak bisa dibaca", () => {
  const basi = cekHardGate({ jamRun: JAM_RUN, jamUpdate: "2026-12-04T06:00:00.000Z", fundingPersenPerHari: 0.1 });
  assert.equal(basi.lolos, false);
  assert.ok(basi.gate.includes("data_basi"));
  const rusak = cekHardGate({ jamRun: JAM_RUN, jamUpdate: "bukan-tanggal", fundingPersenPerHari: 0.1 });
  assert.equal(rusak.lolos, false);
  assert.ok(rusak.gate.includes("data_basi"));
  const segar = cekHardGate({ jamRun: JAM_RUN, jamUpdate: JAM_RUN, fundingPersenPerHari: 0.1 });
  assert.equal(segar.lolos, true);
});

test("hard gate funding_ekstrem: |funding| > 5 tidak lolos; tepat 5 lolos", () => {
  const ekstrem = cekHardGate({ jamRun: JAM_RUN, jamUpdate: JAM_RUN, fundingPersenPerHari: 6 });
  assert.equal(ekstrem.lolos, false);
  assert.ok(ekstrem.gate.includes("funding_ekstrem"));
  const batas = cekHardGate({ jamRun: JAM_RUN, jamUpdate: JAM_RUN, fundingPersenPerHari: 5 });
  assert.equal(batas.lolos, true);
});

test("keMs: detik, milidetik, dan ISO", () => {
  assert.equal(keMs(1764912000), 1764912000000);
  assert.equal(keMs(1764912000000), 1764912000000);
  assert.equal(keMs("2026-12-05T07:00:00.000Z"), Date.parse("2026-12-05T07:00:00.000Z"));
  assert.equal(keMs("tidak-valid"), null);
  assert.equal(keMs(null), null);
});

test("tulisDecisions: append-only, 1 baris per pasangan", () => {
  const dir = mkdtempSync(join(tmpdir(), "longtail-test-"));
  const file = join(dir, "decisions.jsonl");
  tulisDecisions(
    { jam: JAM_RUN, pasangan: "SOLUSDT", keputusan: "lolos", skor_total: 53.33, sub_skor: { funding: 100, basis: 30, delta_oi: 30 }, gate: [], alasan: "" },
    file,
  );
  tulisDecisions(
    { jam: JAM_RUN, pasangan: "XRPUSDT", keputusan: "tidak", skor_total: 10, sub_skor: { funding: 10, basis: 10, delta_oi: 10 }, gate: [], alasan: "" },
    file,
  );
  const baris = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(baris.length, 2);
  assert.equal(JSON.parse(baris[0]).pasangan, "SOLUSDT");
  assert.equal(JSON.parse(baris[1]).keputusan, "tidak");
  rmSync(dir, { recursive: true, force: true });
});

function dekat(a, b) {
  return Math.abs(a - b) < 1e-9;
}

test("hitungBasisPersen: normal, index nol, dan price < index", () => {
  assert.ok(dekat(hitungBasisPersen(105, 100), 5));
  assert.ok(dekat(hitungBasisPersen("0.05", 0.05), 0));
  assert.ok(dekat(hitungBasisPersen(95, 100), -5));
  assert.equal(hitungBasisPersen(100, 0), null);
  assert.equal(hitungBasisPersen(undefined, 100), null);
  assert.equal(hitungBasisPersen(100, undefined), null);
  assert.equal(hitungBasisPersen(null, 100), null);
  assert.equal(hitungBasisPersen("bukan-angka", 100), null);
});

test("cariEntriUnderlying: id cocok, id tidak ada, bukan array", () => {
  const arr = [
    { id: "bitcoin", open_interest_change_percentage_24h: -17.6 },
    { id: "solana", open_interest_change_percentage_24h: -14.97 },
  ];
  assert.equal(cariEntriUnderlying(arr, "solana").id, "solana");
  assert.equal(cariEntriUnderlying(arr, "solana").open_interest_change_percentage_24h, -14.97);
  assert.equal(cariEntriUnderlying(arr, "tidak-ada"), null);
  assert.equal(cariEntriUnderlying([], "solana"), null);
  assert.equal(cariEntriUnderlying(null, "solana"), null);
});

test("ambilDeltaOi: field open_interest_change_percentage_24h (terverifikasi live)", () => {
  const r = ambilDeltaOi({ id: "solana", open_interest_change_percentage_24h: -14.97 });
  assert.equal(r.deltaOi24jPersen, -14.97);
  assert.equal(r.sumber_delta_oi, "open_interest_change_percentage_24h");
  assert.deepEqual(ambilDeltaOi(null), { deltaOi24jPersen: null, sumber_delta_oi: "tidak_tersedia" });
  assert.deepEqual(ambilDeltaOi({ id: "solana" }), { deltaOi24jPersen: null, sumber_delta_oi: "tidak_tersedia" });
});

test("normalisasiPasangan: basis dari price/index; basis mentah dicatat dan di-flag bila menyimpang", () => {
  const pOk = normalisasiPasangan(
    entriSol({ fundingRate: 0.01, basis: -0.5, index: 200 }),
    konteks(),
  );
  assert.ok(dekat(pOk.basis_persen, 0.25));
  assert.equal(pOk.basis_mentah, -0.5);
  assert.ok(dekat(pOk.basis_persen_mentah, 0.25));
  assert.ok(pOk.selisih_basis_persen < 1e-9);
  assert.equal(pOk.basis_mencurigakan, false);
  const pJanggal = normalisasiPasangan(
    { ...entriSol({ fundingRate: 0.01, basis: 0.5, index: 100 }), price: "100", basis: -50 },
    konteks(),
  );
  assert.equal(pJanggal.basis_persen, 0);
  assert.equal(pJanggal.basis_mentah, -50);
  assert.equal(pJanggal.basis_persen_mentah, 50);
  assert.equal(pJanggal.selisih_basis_persen, 50);
  assert.equal(pJanggal.basis_mencurigakan, true);
  assert.ok(pJanggal.alasan.includes("mencurigakan"));
});
