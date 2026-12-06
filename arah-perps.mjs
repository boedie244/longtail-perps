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
      alasan_arah: `negative funding (${fundingPersenPerHari}%/day, |x| >= ${ambang}), 24h OI change up (${deltaOi24jPersen}%), 24h price up (${perubahanHarga24jPersen}%)`,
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
      alasan_arah: `positive funding (${fundingPersenPerHari}%/day, |x| >= ${ambang}), 24h OI change up (${deltaOi24jPersen}%), 24h price down (${perubahanHarga24jPersen}%)`,
    };
  }

  const gagal = [];
  if (absFunding < ambang) gagal.push(`|funding %/day| ${absFunding} < ${ambang}`);
  if (deltaOi24jPersen <= 0) gagal.push(`24h OI change ${deltaOi24jPersen}% not > 0`);
  if (fundingPersenPerHari < 0 && perubahanHarga24jPersen <= 0) {
    gagal.push(`negative funding but 24h price ${perubahanHarga24jPersen}% not > 0`);
  }
  if (fundingPersenPerHari > 0 && perubahanHarga24jPersen >= 0) {
    gagal.push(`positive funding but 24h price ${perubahanHarga24jPersen}% not < 0`);
  }
  if (fundingPersenPerHari === 0) gagal.push("funding 0 (no direction)");
  return {
    arah: "tidak entry",
    alasan_arah: `does not meet direction rule C: ${gagal.join("; ") || "conditions disagree"}`,
  };
}
