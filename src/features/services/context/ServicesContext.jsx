import { createContext, useContext, useState, useCallback, useRef, useEffect } from "react";
import supabase from "../../../supabase/SupabaseClient";
import { offlineDb } from "../../../db/offlineDb";
import { hasInternet } from "../../../offline/connection";
import { isNetworkError } from "../../../offline/cache";

const ServicesContext = createContext(null);

// Services saved on the device for one business (archived ones hidden)
async function readLocalServices(businessId) {
  const all = await offlineDb.services.where({ business_id: businessId }).toArray();
  return all
    .filter((s) => s.is_active !== false)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}

export function ServicesProvider({ children }) {
  const [services, setServices] = useState([]);
  const [loadingServices, setLoadingServices] = useState(false);
  const lastDownload = useRef({});
  const lastBusinessId = useRef(null);

  // Load active services for a business.
  // Online: get them from Supabase and keep a copy on the device.
  // Offline: show the copy kept on the device (no waiting for the internet).
  // options.maxAgeMs -> skip the download if services were downloaded less than this long ago
  const loadServices = useCallback(async (businessId, options = {}) => {
    lastBusinessId.current = businessId;

    if (!businessId) {
      setServices([]);
      return [];
    }

    const { maxAgeMs = 0 } = options;
    if (maxAgeMs > 0 && Date.now() - (lastDownload.current[businessId] || 0) < maxAgeMs) {
      const recent = await readLocalServices(businessId);
      if (recent.length > 0) {
        setServices(recent);
        return recent;
      }
    }

    try {
      setLoadingServices(true);

      // OFFLINE: use the saved copy straight away
      if (!navigator.onLine) {
        const local = await readLocalServices(businessId);
        setServices(local);
        return local;
      }

      // Show the saved copy straight away while the latest is downloaded
      const quick = await readLocalServices(businessId);
      if (quick.length > 0) {
        setServices(quick);
        setLoadingServices(false);
      }

      // ONLINE: fetch from Supabase
      const { data, error } = await supabase
        .from("services")
        .select("*")
        .eq("business_id", businessId)
        .neq("is_active", false) // Exclude archived items
        .order("created_at", { ascending: false });

      if (error) throw error;

      // Keep a fresh copy on the device (marked as already uploaded)
      const existing = await offlineDb.services.where({ business_id: businessId }).toArray();
      const oldKeys = existing.filter((s) => s.synced !== 0).map((s) => s.id);
      await offlineDb.services.bulkDelete(oldKeys);
      await offlineDb.services.bulkPut((data || []).map((s) => ({ ...s, synced: 1 })));

      lastDownload.current[businessId] = Date.now();

      // Services created offline that have not uploaded yet stay on screen
      const waiting = existing.filter((s) => s.synced === 0 && s.is_active !== false);
      const merged = [...waiting, ...(data || [])];
      setServices(merged);
      return merged;
    } catch (err) {
      console.error("Failed to load services, using saved copy:", err);
      // Weak or no connection: fall back to the copy on the device
      try {
        const local = await readLocalServices(businessId);
        setServices(local);
        return local;
      } catch (localErr) {
        setServices([]);
        return [];
      }
    } finally {
      setLoadingServices(false);
    }
  }, []);

  // After offline work was uploaded, refresh the list
  useEffect(() => {
    const refresh = () => {
      if (lastBusinessId.current) loadServices(lastBusinessId.current);
    };
    window.addEventListener("smartbiz:synced", refresh);
    return () => window.removeEventListener("smartbiz:synced", refresh);
  }, [loadServices]);

  // Save a new service on the device (uploaded automatically when the internet is back)
  const saveServiceOffline = useCallback(
    async ({ name, price, businessId }, maybeSent = false) => {
      const local = {
        id: `offline_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name,
        price,
        business_id: businessId,
        is_active: true,
        created_at: new Date().toISOString(),
        synced: 0,
        attempts: 0,
        sending: maybeSent, // true when the server may already have received it
      };
      await offlineDb.services.add(local);
      if (businessId) await loadServices(businessId);
      return local;
    },
    [loadServices]
  );

  // Add new service (saved on the device when there is no internet)
  const addService = useCallback(async ({ name, price, businessId }) => {
    if (!(await hasInternet())) {
      return saveServiceOffline({ name, price, businessId });
    }

    const { data, error } = await supabase
      .from("services")
      .insert([{ name, price, business_id: businessId }])
      .select()
      .single();

    if (error) {
      if (isNetworkError(error)) {
        return saveServiceOffline({ name, price, businessId }, true);
      }
      throw error;
    }

    if (businessId) {
      await loadServices(businessId);
    }

    return data;
  }, [loadServices, saveServiceOffline]);

  return (
    <ServicesContext.Provider
      value={{
        services,
        loadingServices,
        loadServices,
        addService,
      }}
    >
      {children}
    </ServicesContext.Provider>
  );
}

export function useServices() {
  const context = useContext(ServicesContext);
  if (!context) {
    throw new Error("useServices must be used within a ServicesProvider.");
  }
  return context;
}
