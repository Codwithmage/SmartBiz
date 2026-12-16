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
  createCategory as createCategoryService,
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

      // Show what is already on the device straight away, then refresh it from the server
      if (productsRef.current.length === 0) {
        const quick = await readDeviceProducts(businessId);
        if (quick.length > 0) {
          showProducts(quick);
          setLoadingProducts(false);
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
      if (lastBusinessId.current) {
        loadProducts(lastBusinessId.current);
        loadCategories(lastBusinessId.current);
      }
    };
    window.addEventListener("smartbiz:synced", refresh);
    return () => window.removeEventListener("smartbiz:synced", refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadProducts]);

  const lastCategoryDownload = useRef({});

  // Categories saved on the device, A to Z
  const readDeviceCategories = async (businessId) => {
    if (!offlineDb?.categories) return [];
    const rows = await offlineDb.categories.where({ business_id: businessId }).toArray();
    return rows.sort((x, y) => String(x.name || "").localeCompare(String(y.name || "")));
  };

  /**
   * Load Categories with Offline Support
   * options.maxAgeMs -> skip the download if categories were downloaded less than this long ago
   */
  const loadCategories = useCallback(async (businessId, options = {}) => {
    if (!businessId) {
      setCategories([]);
      return [];
    }

    const { maxAgeMs = 0 } = options;
    const isFresh =
      maxAgeMs > 0 && Date.now() - (lastCategoryDownload.current[businessId] || 0) < maxAgeMs;

    setLoadingCategories(true);

    try {
      // Show the copy on the device straight away
      const local = await readDeviceCategories(businessId);
      if (local.length > 0) {
        setCategories(local);
        setLoadingCategories(false);
      }

      if (!navigator.onLine || isFresh) {
        setCategories(local);
        setLoadingCategories(false);
        return local;
      }

      // Download the latest from the server
      const { data, error } = await getCategories(businessId);

      if (error) throw error;

      if (data) {
        // Replace the downloaded copies, but never a category still waiting to upload
        const waiting = local.filter((cat) => cat.synced === 0);
        const oldKeys = local.filter((cat) => cat.synced !== 0).map((cat) => cat.id);
        await offlineDb.categories.bulkDelete(oldKeys);
        await offlineDb.categories.bulkPut(data.map((cat) => ({ ...cat, synced: 1 })));
        lastCategoryDownload.current[businessId] = Date.now();

        const merged = [...waiting, ...data].sort((x, y) =>
          String(x.name || "").localeCompare(String(y.name || ""))
        );
        setCategories(merged);
        setLoadingCategories(false);
        return merged;
      }

      setLoadingCategories(false);
      return local;
    } catch (err) {
      console.error("Error loading categories, using the copy on the device:", err);

      let localFallback = [];
      try {
        localFallback = await readDeviceCategories(businessId);
      } catch (e) {
        localFallback = [];
      }
      setCategories(localFallback);
      setLoadingCategories(false);
      return localFallback;
    }
  }, []);

  // Save a new category on the device (uploaded automatically when the internet is back)
  const saveCategoryOffline = async (businessId, name, description) => {
    const local = {
      id: makeOfflineId(),
      business_id: businessId,
      name,
      description: description || null,
      created_at: new Date().toISOString(),
      synced: 0,
      attempts: 0,
    };
    await offlineDb.categories.add(local);
    setCategories((prev) =>
      [...prev, local].sort((x, y) => String(x.name || "").localeCompare(String(y.name || "")))
    );
    return { data: local, error: null };
  };

  /**
   * Add Category (saved on the device when there is no internet)
   */
  const addCategory = useCallback(async (businessId, formData) => {
    const name = String(formData?.name || "").trim();
    const description = String(formData?.description || "").trim();

    if (!businessId) return { data: null, error: { message: "Business not found. Please refresh." } };
    if (!name) return { data: null, error: { message: "Category name cannot be empty." } };

    // A category name can be used only once
    const existing = await readDeviceCategories(businessId);
    if (existing.some((cat) => String(cat.name || "").trim().toLowerCase() === name.toLowerCase())) {
      return { data: null, error: { message: `A category named "${name}" already exists.` } };
    }

    try {
      if (!(await hasInternet())) {
        return await saveCategoryOffline(businessId, name, description);
      }

      const { data, error } = await createCategoryService({
        ...formData,
        name,
        description: description || null,
        business_id: businessId,
      });

      if (error) {
        if (isNetworkError(error)) return await saveCategoryOffline(businessId, name, description);
        return { data: null, error };
      }

      if (data) {
        await offlineDb.categories.put({ ...data, synced: 1 });
        setCategories((prev) =>
          [...prev, data].sort((x, y) => String(x.name || "").localeCompare(String(y.name || "")))
        );
      }
      return { data, error: null };
    } catch (err) {
      if (isNetworkError(err)) return await saveCategoryOffline(businessId, name, description);
      return { data: null, error: err };
    }
  }, []);

  /**
   * Update Category
   */
  const updateCategory = useCallback(async (id, updates) => {
    // A category that has not uploaded yet can be changed on the device
    if (String(id).startsWith("offline_")) {
      await offlineDb.categories.update(id, updates);
      setCategories((previous) =>
        previous.map((category) => (category.id === id ? { ...category, ...updates } : category))
      );
      return { data: { id, ...updates }, error: null };
    }

    // A saved category needs the internet (no long waiting before telling you)
    if (!navigator.onLine) {
      return {
        data: null,
        error: { message: "You are offline. Editing a saved category needs the internet." },
      };
    }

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
    // A category that has not uploaded yet can be removed from the device
    if (String(id).startsWith("offline_")) {
      const waitingProducts = (await offlineDb.products.toArray()).filter(
        (p) => p.synced === 0 && p.category_id === id
      );
      if (waitingProducts.length > 0) {
        return {
          data: null,
          error: { message: "A product you added offline uses this category, so it cannot be deleted yet." },
        };
      }
      await offlineDb.categories.delete(id);
      setCategories((previous) => previous.filter((category) => category.id !== id));
      return { data: null, error: null };
    }

    if (!navigator.onLine) {
      return {
        data: null,
        error: { message: "You are offline. Deleting a saved category needs the internet." },
      };
    }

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
        addCategory,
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