export function validateReading(value) {
  if (!value || typeof value.wind !== "number" || typeof value.gust !== "number") {
    return { ok: false, error: "reading must contain numeric wind and gust values" };
  }
  if (value.gust < 40) return { ok: false, error: "gust below minimum" };
  if (value.gust < value.wind) return { ok: false, error: "gust below wind speed" };
  return { ok: true };
}
