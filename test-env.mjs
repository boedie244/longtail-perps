// Tes sintetis untuk env.mjs -- tanpa jaringan, kunci palsu dari file temp.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv, ambilKunci, pilihHeader, headerOtorisasi } from "./env.mjs";

const KUNCI_PALSU = "KUNCI-PALSU-UNTUK-TES";
const HOST_PUBLIK = "https://api.coingecko.com/api/v3";
const HOST_PRO = "https://pro-api.coingecko.com/api/v3";

function buatEnvSementara(isi) {
  const dir = mkdtempSync(join(tmpdir(), "longtail-env-"));
  const jalur = join(dir, ".env");
  writeFileSync(jalur, isi);
  return { dir, jalur };
}

function adaHeader(headers, nama) {
  if (!headers) return false;
  if (typeof headers.get === "function") return headers.get(nama) != null;
  return headers[nama] != null;
}

function buatStub(aturan) {
  return async (url, opts = {}) => {
    const status = aturan(url, opts.headers ?? {});
    return { ok: status === 200, status };
  };
}

test("parseEnv: komentar, baris kosong, kutip, dan baris tanpa '='", () => {
  const teks = [
    "# komentar",
    "",
    "A=1",
    'B="dua kata"',
    "C='tiga'",
    "BARIS-TANPA-SAMA-DENGAN",
    "KOSONG=",
    "D = spasi ",
  ].join("\n");
  assert.deepEqual(parseEnv(teks), {
    A: "1",
    B: "dua kata",
    C: "tiga",
    KOSONG: "",
    D: "spasi",
  });
});

test("ambilKunci: membaca kunci dari file temp", () => {
  const { dir, jalur } = buatEnvSementara("COINGECKO_API_KEY=" + KUNCI_PALSU + "\nLAIN=x\n");
  try {
    assert.equal(ambilKunci(jalur), KUNCI_PALSU);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ambilKunci: file hilang -> null", () => {
  assert.equal(ambilKunci(join(tmpdir(), "tidak-ada-longtail-env-test.env")), null);
});

test("ambilKunci: kunci kosong -> null", () => {
  const { dir, jalur } = buatEnvSementara("COINGECKO_API_KEY=\n");
  try {
    assert.equal(ambilKunci(jalur), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ambilKunci: file tanpa COINGECKO_API_KEY -> null", () => {
  const { dir, jalur } = buatEnvSementara("LAIN=x\n");
  try {
    assert.equal(ambilKunci(jalur), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pilihHeader: pro ok di host publik", async () => {
  const { dir, jalur } = buatEnvSementara("COINGECKO_API_KEY=" + KUNCI_PALSU + "\n");
  try {
    const stub = buatStub((url, headers) =>
      url.startsWith(HOST_PUBLIK) && adaHeader(headers, "x-cg-pro-api-key") ? 200 : 401,
    );
    assert.deepEqual(await pilihHeader({ fetchFn: stub, pathEnv: jalur }), {
      namaHeader: "x-cg-pro-api-key",
      basisUrl: HOST_PUBLIK,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pilihHeader: pro 401 lalu demo ok di host publik", async () => {
  const { dir, jalur } = buatEnvSementara("COINGECKO_API_KEY=" + KUNCI_PALSU + "\n");
  try {
    const stub = buatStub((url, headers) =>
      url.startsWith(HOST_PUBLIK) && adaHeader(headers, "x-cg-demo-api-key") ? 200 : 401,
    );
    assert.deepEqual(await pilihHeader({ fetchFn: stub, pathEnv: jalur }), {
      namaHeader: "x-cg-demo-api-key",
      basisUrl: HOST_PUBLIK,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pilihHeader: pro 401 di host publik lalu pro ok di host pro", async () => {
  const { dir, jalur } = buatEnvSementara("COINGECKO_API_KEY=" + KUNCI_PALSU + "\n");
  try {
    const stub = buatStub((url, headers) =>
      url.startsWith(HOST_PRO) && adaHeader(headers, "x-cg-pro-api-key") ? 200 : 401,
    );
    assert.deepEqual(await pilihHeader({ fetchFn: stub, pathEnv: jalur }), {
      namaHeader: "x-cg-pro-api-key",
      basisUrl: HOST_PRO,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pilihHeader: semua ditolak -> lempar 'kedua header CoinGecko ditolak'", async () => {
  const { dir, jalur } = buatEnvSementara("COINGECKO_API_KEY=" + KUNCI_PALSU + "\n");
  try {
    const stub = buatStub(() => 401);
    await assert.rejects(() => pilihHeader({ fetchFn: stub, pathEnv: jalur }), /kedua header CoinGecko ditolak/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pilihHeader: tanpa kunci -> null dan fetch tidak dipanggil", async () => {
  const { dir, jalur } = buatEnvSementara("LAIN=x\n");
  try {
    const stub = async () => {
      throw new Error("fetch tidak boleh dipanggil");
    };
    assert.equal(await pilihHeader({ fetchFn: stub, pathEnv: jalur }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("headerOtorisasi: membangun objek header dari kunci", () => {
  const { dir, jalur } = buatEnvSementara("COINGECKO_API_KEY=" + KUNCI_PALSU + "\n");
  try {
    assert.deepEqual(headerOtorisasi("x-cg-pro-api-key", jalur), { "x-cg-pro-api-key": KUNCI_PALSU });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("headerOtorisasi: tanpa nama atau tanpa kunci -> {}", () => {
  const { dir, jalur } = buatEnvSementara("COINGECKO_API_KEY=" + KUNCI_PALSU + "\n");
  try {
    assert.deepEqual(headerOtorisasi(undefined, jalur), {});
    assert.deepEqual(headerOtorisasi("x-cg-pro-api-key", join(tmpdir(), "tidak-ada-longtail-env-test.env")), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
