// Makes two reads of the same barcode compare as equal.
// A 12-digit UPC-A code and its 13-digit EAN-13 form (with a leading 0) are the same product,
// and different scanners/cameras report them differently, so leading zeros are ignored.
export function normalizeBarcode(value) {
  const text = String(value ?? "").trim().toLowerCase();
  return /^\d+$/.test(text) ? text.replace(/^0+(?=\d)/, "") : text;
}
