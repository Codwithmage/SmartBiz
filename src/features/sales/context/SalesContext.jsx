import { createContext, useContext, useState, useCallback, useEffect, useRef } from "react";
import supabase from "../../../supabase/SupabaseClient";
import {
  createSale as createSaleService,
  updateSaleStatus as updateSaleStatusService,
} from "../services/saleService";
import { offlineDb } from "../../../db/offlineDb";
import { isNetworkError, readCache, saveCache } from "../../../offline/cache";
import { lowerSavedStock } from "../../../offline/stock";

const SalesContext = createContext(null);

// To save data, the sales list is not downloaded in full every time:
//  - the first time (and about every 12 hours) the last 90 days are downloaded
//  - every other time only the last 3 days are downloaded and joined to the copy on the device
const FULL_DAYS = 90;
const QUICK_DAYS = 3;
const FULL_REFRESH_MS = 12 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const SALES_SELECT = `
  *,
  sale_items (
    id,
    product_id,
    product_name,
    quantity,
    unit_price,
    cost_price,
    total_price
  )
`;

const isWaiting = (row) => row?.synced === 0 || row?.synced === false;
const newestFirst = (a, b) => new Date(b.created_at) - new Date(a.created_at);

async function readDeviceSales(businessId) {
  const all = await offlineDb.sales.toArray();
  return all
    .filter((s) => String(s.business_id) === String(businessId))
    .sort(newestFirst);
}

// Download new sales and keep them on the device
async function downloadSales(businessId) {
  const key = `sales_full:${businessId}`;
  const lastFull = readCache(key);
  const onDevice = (await readDeviceSales(businessId)).filter((s) => !isWaiting(s));

  const needFull =
    !lastFull || Date.now() - lastFull > FULL_REFRESH_MS || onDevice.length === 0;

  const since = new Date(Date.now() - (needFull ? FULL_DAYS : QUICK_DAYS) * DAY_MS);

  const { data, error } = await supabase
    .from("sales")
    .select(SALES_SELECT)
    .eq("business_id", businessId)
    .gte("created_at", since.toISOString())
    .order("created_at", { ascending: false });

  if (error) throw error;

  // Replace old downloaded copies (never anything still waiting to upload)
  const oldKeys = onDevice
    .filter((s) => needFull || new Date(s.created_at) >= since)
    .map((s) => s.id);
  await offlineDb.sales.bulkDelete(oldKeys);
  await offlineDb.sales.bulkPut((data || []).map((s) => ({ ...s, synced: 1 })));

  if (needFull) saveCache(key, Date.now());
}

// Quick check that the internet really works (phones often say "online" when it is not).
// Gives up after 2.5 seconds so a sale never has to wait long.
async function hasInternet() {
  if (!navigator.onLine) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);

  try {
    await fetch(`${import.meta.env.VITE_SUPABASE_URL}/rest/v1/`, {
      method: "HEAD",
      headers: { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY },
      signal: controller.signal,
      cache: "no-store",
    });
    return true; // any reply means the server can be reached
  } catch (err) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function SalesProvider({ children }) {
  const [sales, setSales] = useState([]);
  const [loadingSales, setLoadingSales] = useState(false);
  const lastBusinessId = useRef(null);

  // Load sales: download only what is new (when online), then show the copy on the device
  const loadSales = useCallback(async (businessId) => {
    lastBusinessId.current = businessId;

    if (!businessId) {
      setSales([]);
      return [];
    }

    setLoadingSales(true);

    try {
      if (navigator.onLine) {
        try {
          await downloadSales(businessId);
        } catch (err) {
          console.error("Failed to download sales, using the copy on the device:", err);
        }
      }

      const local = await readDeviceSales(businessId);
      setSales(local);
      return local;
    } catch (err) {
      console.error("Failed to read sales from the device:", err);
      return [];
    } finally {
      setLoadingSales(false);
    }
  }, []);

  // After offline sales were uploaded, refresh the list
  useEffect(() => {
    const refresh = () => {
      if (lastBusinessId.current) loadSales(lastBusinessId.current);
    };
    window.addEventListener("smartbiz:synced", refresh);
    return () => window.removeEventListener("smartbiz:synced", refresh);
  }, [loadSales]);

  // Download older sales (before the last 90 days saved on the device) for a custom date range
  const fetchOlderSales = useCallback(async (businessId, fromISO, toISO) => {
    if (!businessId) return { data: [], error: null };

    const { data, error } = await supabase
      .from("sales")
      .select(SALES_SELECT)
      .eq("business_id", businessId)
      .gte("created_at", fromISO)
      .lt("created_at", toISO)
      .order("created_at", { ascending: false });

    return { data: data || [], error };
  }, []);

  // Save a sale on the device (uploaded automatically later by useNetworkSync)
  const saveSaleOffline = useCallback(async (salePayload) => {
    const offlineSale = {
      ...salePayload,
      id: `offline_${Date.now()}`,
      created_at: new Date().toISOString(),
      synced: 0, // Picked up and uploaded by useNetworkSync when online
    };

    await offlineDb.sales.add(offlineSale);
    setSales((prev) => [offlineSale, ...prev]);
    return { data: offlineSale, error: null };
  }, []);

  // Add sale (Online direct insert vs Offline Dexie save)
  const addSale = useCallback(async (salePayload) => {
    // No internet (or too weak to be useful): save on the device straight away
    if (!(await hasInternet())) {
      return saveSaleOffline(salePayload);
    }

    try {
      // ONLINE: Send directly to Supabase
      const { data, error } = await createSaleService(salePayload);

      if (!error && data) {
        // Update the copy on the device instead of downloading everything again
        await lowerSavedStock(salePayload.items);

        const newSale = {
          ...data,
          sale_items: (salePayload.items || []).map((item) => ({
            product_id: item.product_id,
            product_name: item.product_name,
            quantity: item.quantity,
            unit_price: item.unit_price,
            cost_price: item.cost_price || 0,
            total_price: item.unit_price * item.quantity,
          })),
          synced: 1,
        };
        await offlineDb.sales.put(newSale);
        setSales((prev) => [newSale, ...prev.filter((s) => s.id !== newSale.id)]);

        return { data, error: null };
      }

      // The connection dropped before the sale reached the server: keep it on the device.
      // (If the sale itself was already saved, error.saleId is set and we must not save it twice.)
      if (error && isNetworkError(error) && !error.saleId) {
        return saveSaleOffline(salePayload);
      }

      return { data, error };
    } catch (err) {
      if (isNetworkError(err)) return saveSaleOffline(salePayload);
      return { data: null, error: err };
    }
  }, [saveSaleOffline]);

  // Update payment status (optimistic local update + remote update)
  const updatePaymentStatus = useCallback(
    async (saleId, amountPaid, newStatus = "paid", businessId) => {
      const patch = { amount_paid: amountPaid, payment_status: newStatus };
      const showPatch = () =>
        setSales((prevSales) =>
          prevSales.map((sale) => (sale.id === saleId ? { ...sale, ...patch } : sale))
        );

      if (!navigator.onLine) {
        const local = await offlineDb.sales.get(saleId);

        // A sale that has not been uploaded yet carries the change with it
        if (local && isWaiting(local)) {
          await offlineDb.sales.update(saleId, patch);
          showPatch();
          return { data: { id: saleId, ...patch }, error: null };
        }

        // A sale that is already on the server needs the internet
        return {
          data: null,
          error: {
            message:
              "You are offline. Connect to the internet to record a payment on a sale that was already uploaded.",
          },
        };
      }

      const { data, error } = await updateSaleStatusService(saleId, amountPaid, newStatus);

      if (!error) {
        await offlineDb.sales.update(saleId, patch);
        showPatch();
        if (businessId) await loadSales(businessId);
      }

      return { data, error };
    },
    [loadSales]
  );

  return (
    <SalesContext.Provider
      value={{
        sales,
        loadingSales,
        loadSales,
        fetchOlderSales,
        addSale,
        updatePaymentStatus,
      }}
    >
      {children}
    </SalesContext.Provider>
  );
}

export function useSales() {
  const context = useContext(SalesContext);
  if (!context) {
    throw new Error("useSales must be used within a SalesProvider.");
  }
  return context;
}
