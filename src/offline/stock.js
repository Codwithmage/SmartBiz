import { offlineDb } from "../db/offlineDb";

const isWaiting = (row) => row?.synced === 0 || row?.synced === false;

/**
 * Takes a product list and removes the quantities of sales that were made
 * offline but have not uploaded yet, so the stock you see is always correct.
 */
export async function applyPendingSales(products) {
  const waitingSales = (await offlineDb.sales.toArray()).filter(isWaiting);
  if (waitingSales.length === 0) return products;

  const sold = {};
  waitingSales.forEach((sale) => {
    (sale.items || []).forEach((item) => {
      if (item.product_id) {
        sold[item.product_id] = (sold[item.product_id] || 0) + Number(item.quantity || 0);
      }
    });
  });

  return products.map((p) => {
    const qtySold = sold[p.id];
    if (!qtySold || p.quantity == null) return p;
    return { ...p, quantity: Math.max(0, Number(p.quantity) - qtySold) };
  });
}

/**
 * After a sale reached the server, lower the stock saved on the device too,
 * so the app does not need to download all products again.
 */
export async function lowerSavedStock(items) {
  for (const item of items || []) {
    if (!item.product_id) continue;
    const product = await offlineDb.products.get(item.product_id);
    if (!product || product.quantity == null) continue;
    await offlineDb.products.update(item.product_id, {
      quantity: Math.max(0, Number(product.quantity) - Number(item.quantity || 0)),
    });
  }
}
