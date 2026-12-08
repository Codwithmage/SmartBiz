import {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  useEffect,
} from "react";
import { offlineDb } from "../../../db/offlineDb";
import { applyPendingSales } from "../../../offline/stock";
import { hasInternet } from "../../../offline/connection";
import { isNetworkError } from "../../../offline/cache";
import {
  getProducts,
  getCategories,
  createProduct as createProductService,
  updateCategory as updateCategoryService,
  deleteCategory as deleteCategoryService,
} from "../services/inventoryService";

const InventoryContext = createContext(null);

const makeOfflineId = () =>
  `offline_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

function InventoryProvider({ children }) {
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);

  const [loadingProducts, setLoadingProducts] = useState(false);
  const [loadingCategories, setLoadingCategories] = useState(false);
  const [creatingProduct, setCreatingProduct] = useState(false);

  // To save data: remember what is on screen and when products were last downloaded
  const productsRef = useRef([]);
  const lastDownload = useRef({});
  const lastBusinessId = useRef(null);

  /**
   * Show a list of products from the device, keeping the order already on screen
   */
  const readDeviceProducts = async (businessId) => {
    const allRows = await offlineDb.products.where({ business_id: businessId }).toArray();
    const rows = allRows.filter((r) => r.is_active !== false); // hide removed products
    const current = productsRef.current;
    let ordered = rows;

    if (current.length > 0) {
      const byId = new Map(rows.map((r) => [r.id, r]));
      ordered = current.map((p) => byId.get(p.id)).filter(Boolean);
      const shown = new Set(ordered.map((p) => p.id));
      rows.forEach((r) => {
        if (!shown.has(r.id)) ordered.push(r);
      });
    }

    return applyPendingSales(ordered);
  };

  const showProducts = (list) => {
    productsRef.current = list;
    setProducts(list);
  };

  /**
   * Load Products with Offline Support
   * options.localOnly  -> never download, just refresh the screen from the device
   * options.maxAgeMs   -> skip the download if products were downloaded less than this long ago
   */
  const loadProducts = useCallback(async (businessId, options = {}) => {
    lastBusinessId.current = businessId;

    if (!businessId) {
      showProducts([]);
      return [];
    }

    const { localOnly = false, maxAgeMs = 0 } = options;
    const downloadedAt = lastDownload.current[businessId] || 0;
    const isFresh = maxAgeMs > 0 && Date.now() - downloadedAt < maxAgeMs;
    const mustUseDevice = !navigator.onLine || localOnly || isFresh;

    setLoadingProducts(true);

    try {
      // 1. Use the copy on the device (offline, or recent enough)
      if (mustUseDevice) {
        const local = await readDeviceProducts(businessId);
        if (local.length > 0 || !navigator.onLine || localOnly) {
          showProducts(local);
          setLoadingProducts(false);
          return local;
        }
      }

      // 2. Download from the server
      const { data, error } = await getProducts(businessId);

      if (error) throw error;

      if (data) {
        // Products you removed ("archived") are not shown or kept on the device
        const activeData = data.filter((p) => p.is_active !== false);

        // Keep a fresh copy on the device (marked as already uploaded)
        if (offlineDb?.products) {
          const existing = await offlineDb.products
            .where({ business_id: businessId })
            .toArray();
          // remove old downloaded copies, but never anything still waiting to upload
          const oldKeys = existing.filter((p) => p.synced !== 0).map((p) => p.id);
          await offlineDb.products.bulkDelete(oldKeys);
          await offlineDb.products.bulkPut(activeData.map((p) => ({ ...p, synced: 1 })));
        }
        lastDownload.current[businessId] = Date.now();
        // Products created offline that have not uploaded yet stay on screen
        const waiting = (
          await offlineDb.products.where({ business_id: businessId }).toArray()
        ).filter((p) => p.synced === 0);
        const shown = await applyPendingSales([...waiting, ...activeData]);
        showProducts(shown);
        setLoadingProducts(false);
        return shown;
      }

      setLoadingProducts(false);
      return [];
    } catch (err) {
      console.error("Error loading products, using the copy on the device:", err);

      let localFallback = [];
      try {
        localFallback = await readDeviceProducts(businessId);
      } catch (e) {
        localFallback = [];
      }
      showProducts(localFallback);
      setLoadingProducts(false);
      return localFallback;
    }
  }, []);

  // After offline work has been uploaded, download the real stock once
  useEffect(() => {
    const refresh = () => {
      if (lastBusinessId.current) loadProducts(lastBusinessId.current);
    };
    window.addEventListener("smartbiz:synced", refresh);
    return () => window.removeEventListener("smartbiz:synced", refresh);
  }, [loadProducts]);

  /**
   * Load Categories with Offline Support
   */
  const loadCategories = useCallback(async (businessId) => {
    if (!businessId) {
      setCategories([]);
      return [];
    }

    setLoadingCategories(true);

    try {
      // 1. OFFLINE FLOW: Load categories from local Dexie database
      if (!navigator.onLine) {
        let localCategories = [];
        if (offlineDb?.categories) {
          localCategories = await offlineDb.categories
            .where({ business_id: businessId })
            .toArray();
        }
        setCategories(localCategories || []);
        setLoadingCategories(false);
        return localCategories || [];
      }

      // 2. ONLINE FLOW: Fetch categories from service
      const { data, error } = await getCategories(businessId);

      if (error) throw error;

      if (data) {
        // Keep a fresh copy on the device
        if (offlineDb?.categories) {
          const existing = await offlineDb.categories
            .where({ business_id: businessId })
            .toArray();
          await offlineDb.categories.bulkDelete(existing.map((c) => c.id));
          await offlineDb.categories.bulkPut(data);
        }
        setCategories(data);
      }

      setLoadingCategories(false);
      return data || [];
    } catch (err) {
      console.error("Error loading categories:", err);

      // Fallback to local Dexie database safely if network request fails
      let localFallback = [];
      if (offlineDb?.categories) {
        localFallback = await offlineDb.categories
          .where({ business_id: businessId })
          .toArray();
      }
      setCategories(localFallback || []);
      setLoadingCategories(false);
      return localFallback || [];
    }
  }, []);

  /**
   * Update Category
   */
  const updateCategory = useCallback(async (id, updates) => {
    const { data, error } = await updateCategoryService(id, updates);

    if (!error) {
      setCategories((previous) =>
        previous.map((category) =>
          category.id === id ? { ...category, ...updates } : category
        )
      );
      // Synchronize update to local storage safely
      if (data && offlineDb?.categories) {
        await offlineDb.categories.put(data);
      }
    }

    return { data, error };
  }, []);

  /**
   * Delete Category
   */
  const deleteCategory = useCallback(async (id) => {
    const { data, error } = await deleteCategoryService(id);

    if (!error) {
      setCategories((previous) =>
        previous.filter((category) => category.id !== id)
      );
      // Remove from local cache safely
      if (offlineDb?.categories) {
        await offlineDb.categories.delete(id);
      }
    }

    return { data, error };
  }, []);

  // Save a new product on the device (uploaded automatically when the internet is back)
  const saveProductOffline = async (payload, maybeSent = false) => {
    const category = payload.category_id
      ? await offlineDb.categories.get(payload.category_id)
      : null;

    const localProduct = {
      id: makeOfflineId(),
      business_id: payload.business_id,
      created_by: payload.created_by ?? null,
      category_id: payload.category_id ?? null,
      name: payload.name,
      description: payload.description ?? null,
      cost_price: payload.cost_price,
      selling_price: payload.selling_price,
      initial_quantity: payload.initial_quantity,
      quantity: payload.initial_quantity,
      reorder_level: payload.reorder_level,
      unit: payload.unit,
      barcode: payload.barcode ?? null,
      status: payload.status || "ACTIVE",
      categories: category ? { id: category.id, name: category.name } : null,
      created_at: new Date().toISOString(),
      synced: 0, // uploaded automatically later by useNetworkSync
      attempts: 0,
      sending: maybeSent, // true when the server may already have received it
      _payload: payload, // the original details, sent to the server later
    };

    await offlineDb.products.add(localProduct);
    showProducts([localProduct, ...productsRef.current]);
    return { data: localProduct, error: null };
  };

  /**
   * Create Product (saved on the device when there is no internet)
   */
  const createProduct = useCallback(async (payload) => {
    setCreatingProduct(true);

    try {
      if (!(await hasInternet())) {
        return await saveProductOffline(payload);
      }

      const { data, error } = await createProductService(payload);

      if (error) {
        if (isNetworkError(error)) return await saveProductOffline(payload, true);
        console.error("Product creation failed:", error);
        return { data: null, error };
      }

      // Cache the newly created product in IndexedDB safely
      if (data) {
        if (offlineDb?.products) {
          await offlineDb.products.put({ ...data, synced: 1 });
        }
        showProducts([data, ...productsRef.current]);
      }

      return { data, error: null };
    } catch (err) {
      if (isNetworkError(err)) return await saveProductOffline(payload, true);
      return { data: null, error: err };
    } finally {
      setCreatingProduct(false);
    }
  }, []);

  /**
   * Refresh Everything
   */
  const refreshInventory = useCallback(
    async (businessId) => {
      await Promise.all([
        loadProducts(businessId),
        loadCategories(businessId),
      ]);
    },
    [loadProducts, loadCategories]
  );

  /**
   * Clear Cache
   */
  const clearInventory = () => {
    setProducts([]);
    setCategories([]);
  };

  return (
    <InventoryContext.Provider
      value={{
        products,
        categories,
        loadingProducts,
        loadingCategories,
        creatingProduct,
        loadProducts,
        loadCategories,
        updateCategory,
        deleteCategory,
        createProduct,
        refreshInventory,
        clearInventory,
      }}
    >
      {children}
    </InventoryContext.Provider>
  );
}

function useInventory() {
  const context = useContext(InventoryContext);

  if (!context) {
    throw new Error(
      "useInventory must be used inside InventoryProvider."
    );
  }

  return context;
}

export { InventoryProvider, useInventory };