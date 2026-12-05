import { appendFileSync } from "node:fs";

// keMs: terima timestamp Unix-detik, Unix-milidetik, atau string ISO.
// Kembalikan milidetik (number), atau null bila tidak bisa dibaca.
export function keMs(ts) {
  if (ts === null || ts === undefined) return null;
  if (typeof ts === "number") {
    if (!Number.isFinite(ts)) return null;
    return ts < 1e11 ? ts * 1000 : ts;
  }
  if (typeof ts === "string") {
    const s = ts.trim();
    if (s === "") return null;
    if (/^-?\d+(\.\d+)?$/.test(s)) return keMs(Number(s));
    const d = Date.parse(s);
    return Number.isNaN(d) ? null : d;
  }
  return null;
}

export const BATAS_BASI_MS = 24 * 60 * 60 * 1000; // 24 jam
export const BATAS_FUNDING_EKSTREM = 5; // |funding %/hari| > 5

// Hard gate: hanya mengecualikan, tidak pernah menambah lolos.
// - data_basi: jam_update lebih dari 24 jam sebelum jam_run, atau tidak bisa
//   dibaca -> tidak lolos.
// - funding_ekstrem: |funding %/hari| > 5 -> tidak lolos + flag.
export function cekHardGate({ jamRun, jamUpdate, fundingPersenPerHari }) {
  const gate = [];
  const alasan = [];
  const runMs = keMs(jamRun);
  const updateMs = keMs(jamUpdate);
  if (runMs === null) {
    gate.push("jam_run_tidak_bisa_dibaca");
    alasan.push("jam_run tidak bisa dibaca");
  }
  if (updateMs === null) {
    gate.push("data_basi");
    alasan.push("jam_update tidak bisa dibaca");
  } else if (runMs !== null && runMs - updateMs > BATAS_BASI_MS) {
    gate.push("data_basi");
    alasan.push(
      `data basi: jam_update ${new Date(updateMs).toISOString()} lebih dari 24 jam sebelum jam_run ${new Date(runMs).toISOString()}`,
    );
  }
  if (typeof fundingPersenPerHari === "number" && Math.abs(fundingPersenPerHari) > BATAS_FUNDING_EKSTREM) {
    gate.push("funding_ekstrem");
    alasan.push(`funding ekstrem: |funding %/hari| ${Math.abs(fundingPersenPerHari)} > ${BATAS_FUNDING_EKSTREM}`);
  }
  return { lolos: gate.length === 0, gate, alasan: alasan.join("; ") };
}

// Append-only ke decisions.jsonl: 1 baris per pasangan per run.
// decision: { jam, pasangan, keputusan ("lolos" | "pantau" | "tidak"),
//   skor_total, sub_skor { funding, basis, delta_oi }, gate, alasan }
export function tulisDecisions(decision, file = "decisions.jsonl") {
  const baris = {
    jam: decision.jam,
    pasangan: decision.pasangan,
    keputusan: decision.keputusan,
    skor_total: decision.skor_total,
    sub_skor: decision.sub_skor,
    gate: decision.gate ?? [],
    alasan: decision.alasan ?? "",
  };
  appendFileSync(file, JSON.stringify(baris) + "\n", "utf8");
  return baris;
}

// tentukanKeputusan: "lolos" bila lolos; "pantau" bila diskoring, tidak kena
// hard gate, tapi tidak lolos (tanpa ambang skor); "tidak" bila kena hard gate.
export function tentukanKeputusan({ lolos, gateLolos }) {
  if (lolos) return "lolos";
  if (gateLolos) return "pantau";
  return "tidak";
}
