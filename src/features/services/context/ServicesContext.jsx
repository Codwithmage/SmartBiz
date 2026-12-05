import { createContext, useContext, useState, useCallback } from "react";
import supabase from "../../../supabase/SupabaseClient";
import { offlineDb } from "../../../db/offlineDb";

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

  // Load active services for a business.
  // Online: get them from Supabase and keep a copy on the device.
  // Offline: show the copy kept on the device (no waiting for the internet).
  const loadServices = useCallback(async (businessId) => {
    if (!businessId) {
      setServices([]);
      return [];
    }

    try {
      setLoadingServices(true);

      // OFFLINE: use the saved copy straight away
      if (!navigator.onLine) {
        const local = await readLocalServices(businessId);
        setServices(local);
        return local;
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

      setServices(data || []);
      return data || [];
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

  // Add new service
  const addService = useCallback(async ({ name, price, businessId }) => {
    const { data, error } = await supabase
      .from("services")
      .insert([{ name, price, business_id: businessId }])
      .select()
      .single();

    if (error) throw error;

    if (businessId) {
      await loadServices(businessId);
    }

    return data;
  }, [loadServices]);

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
