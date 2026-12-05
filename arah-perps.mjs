// Aturan arah C (desain final).
// LONG bila funding negatif DAN |funding %/hari| >= 0,05 DAN delta OI 24j > 0
//   DAN perubahan harga 24j > 0.
// SHORT bila funding positif DAN |funding %/hari| >= 0,05 DAN delta OI 24j > 0
//   DAN perubahan harga 24j < 0.
// Selain itu: "tidak entry".

export const AMBANG_FUNDING_PERSEN_PER_HARI = 0.05;

export function tentukanArah({ fundingPersenPerHari, deltaOi24jPersen, perubahanHarga24jPersen }) {
  const ambang = AMBANG_FUNDING_PERSEN_PER_HARI;
  const absFunding = Math.abs(fundingPersenPerHari);

  if (
    fundingPersenPerHari < 0 &&
    absFunding >= ambang &&
    deltaOi24jPersen > 0 &&
    perubahanHarga24jPersen > 0
  ) {
    return {
      arah: "LONG",
      alasan_arah: `funding negatif (${fundingPersenPerHari}%/hari, |x| >= ${ambang}), delta OI 24j naik (${deltaOi24jPersen}%), harga 24j naik (${perubahanHarga24jPersen}%)`,
    };
  }

  if (
    fundingPersenPerHari > 0 &&
    absFunding >= ambang &&
    deltaOi24jPersen > 0 &&
    perubahanHarga24jPersen < 0
  ) {
    return {
      arah: "SHORT",
      alasan_arah: `funding positif (${fundingPersenPerHari}%/hari, |x| >= ${ambang}), delta OI 24j naik (${deltaOi24jPersen}%), harga 24j turun (${perubahanHarga24jPersen}%)`,
    };
  }

  const gagal = [];
  if (absFunding < ambang) gagal.push(`|funding %/hari| ${absFunding} < ${ambang}`);
  if (deltaOi24jPersen <= 0) gagal.push(`delta OI 24j ${deltaOi24jPersen}% tidak > 0`);
  if (fundingPersenPerHari < 0 && perubahanHarga24jPersen <= 0) {
    gagal.push(`funding negatif tapi harga 24j ${perubahanHarga24jPersen}% tidak > 0`);
  }
  if (fundingPersenPerHari > 0 && perubahanHarga24jPersen >= 0) {
    gagal.push(`funding positif tapi harga 24j ${perubahanHarga24jPersen}% tidak < 0`);
  }
  if (fundingPersenPerHari === 0) gagal.push("funding 0 (tidak ada arah)");
  return {
    arah: "tidak entry",
    alasan_arah: `tidak memenuhi aturan arah C: ${gagal.join("; ") || "kondisi tidak sepakat"}`,
  };
}
