import { useEffect, useState, useCallback, useRef } from 'react';
import { offlineDb } from '../db/offlineDb';
import supabase from '../supabase/SupabaseClient';

const RETRY_EVERY_MS = 30000; // while online, try again every 30 seconds
const MAX_ATTEMPTS = 10;      // after this many real failures, stop retrying one sale

const isConnectionProblem = (message = '') =>
  /failed to fetch|networkerror|network request failed|load failed|fetch failed|network error|timed? ?out/i.test(message);

// Uploads offline sales properly: the sale first, then its items.
// Safe to run again and again: it never saves the same sale or the same items twice.
const isWaitingRow = (row) => row.synced === 0 || row.synced === false;
const byCreated = (a, b) => new Date(a.created_at) - new Date(b.created_at);

// Uploads products that were created offline. Safe to run again and again.
async function syncProducts() {
  let uploaded = 0;
  try {
    const rows = (await offlineDb.products.toArray())
      .filter(isWaitingRow)
      .filter((r) => (r.attempts || 0) < MAX_ATTEMPTS)
      .sort(byCreated);

    for (const row of rows) {
      if (!row._payload) {
        await offlineDb.products.delete(row.id);
        continue;
      }

      let realId = null;

      // An earlier try may have reached the server (reply lost on a weak network): look first
      if (row.sending) {
        const { data: found } = await supabase
          .from('products')
          .select('id')
          .eq('business_id', row.business_id)
          .eq('name', row._payload.name)
          .gte('created_at', new Date(new Date(row.created_at).getTime() - 60000).toISOString())
          .limit(1);
        if (found && found.length > 0) realId = found[0].id;
      }

      if (!realId) {
        await offlineDb.products.update(row.id, { sending: true });

        const { data, error } = await supabase.rpc('inventory_create_product', {
          p_payload: row._payload,
        });

        if (error) {
          console.error('Supabase sync error on products:', error.message);
          if (isConnectionProblem(error.message) || error.code === '42501') return uploaded;
          await offlineDb.products.update(row.id, {
            sending: false,
            attempts: (row.attempts || 0) + 1,
            sync_error: error.message,
          });
          continue;
        }

        realId = data?.id ?? data?.[0]?.id ?? null;

        // If the reply did not include the new product's ID, find it by name
        if (!realId) {
          const { data: found } = await supabase
            .from('products')
            .select('id')
            .eq('business_id', row.business_id)
            .eq('name', row._payload.name)
            .gte('created_at', new Date(new Date(row.created_at).getTime() - 60000).toISOString())
            .order('created_at', { ascending: false })
            .limit(1);
          if (found && found.length > 0) realId = found[0].id;
        }
      }

      // Sales made offline may use this product's temporary ID: point them to the real one
      if (realId) {
        const waitingSales = (await offlineDb.sales.toArray()).filter(isWaitingRow);
        for (const sale of waitingSales) {
          if ((sale.items || []).some((i) => i.product_id === row.id)) {
            await offlineDb.sales.update(sale.id, {
              items: sale.items.map((i) =>
                i.product_id === row.id ? { ...i, product_id: realId } : i
              ),
            });
          }
        }
      }

      await offlineDb.products.delete(row.id);
      uploaded++;
    }
  } catch (err) {
    console.error('Error syncing products:', err);
  }
  return uploaded;
}

// Uploads services that were created offline. Safe to run again and again.
async function syncServices() {
  let uploaded = 0;
  try {
    const rows = (await offlineDb.services.toArray())
      .filter(isWaitingRow)
      .filter((r) => (r.attempts || 0) < MAX_ATTEMPTS)
      .sort(byCreated);

    for (const row of rows) {
      let alreadyThere = false;

      if (row.sending) {
        const { data: found } = await supabase
          .from('services')
          .select('id')
          .eq('business_id', row.business_id)
          .eq('name', row.name)
          .gte('created_at', new Date(new Date(row.created_at).getTime() - 60000).toISOString())
          .limit(1);
        alreadyThere = !!(found && found.length > 0);
      }

      if (!alreadyThere) {
        await offlineDb.services.update(row.id, { sending: true });

        const { error } = await supabase
          .from('services')
          .insert([{ name: row.name, price: row.price, business_id: row.business_id }]);

        if (error) {
          console.error('Supabase sync error on services:', error.message);
          if (isConnectionProblem(error.message) || error.code === '42501') return uploaded;
          await offlineDb.services.update(row.id, {
            sending: false,
            attempts: (row.attempts || 0) + 1,
            sync_error: error.message,
          });
          continue;
        }
      }

      await offlineDb.services.delete(row.id);
      uploaded++;
    }
  } catch (err) {
    console.error('Error syncing services:', err);
  }
  return uploaded;
}

async function syncSales() {
  let uploaded = 0; // how many sales were uploaded in this round
  try {
    const allSales = await offlineDb.sales.toArray();

    const pendingSales = allSales
      .filter(
        (item) => item.synced === 0 || item.synced === false || item.synced === undefined || item.synced === null
      )
      .filter((item) => (item.attempts || 0) < MAX_ATTEMPTS)
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

    for (const sale of pendingSales) {
      const {
        id,
        synced,
        items,
        sale_items,
        receipt_number,
        server_sale_id,
        attempts,
        sync_error,
        ...saleData
      } = sale;

      // A sale of a product that was created offline waits until that product has uploaded
      if (
        (items || []).some(
          (i) => typeof i.product_id === 'string' && i.product_id.startsWith('offline_')
        )
      ) {
        continue;
      }

      const markFailed = async (message) => {
        console.error('Supabase sync error on sales:', message);
        if (isConnectionProblem(message)) return 'stop'; // bad connection: not the sale's fault
        await offlineDb.sales.update(id, {
          attempts: (attempts || 0) + 1,
          sync_error: message,
        });
        return 'next';
      };

      // 1. Find or create the sale on the server
      let serverSaleId = server_sale_id;

      // Was this sale already saved earlier (e.g. the reply got lost on a weak network)?
      if (!serverSaleId && saleData.business_id && saleData.created_at) {
        const { data: existing } = await supabase
          .from('sales')
          .select('id')
          .eq('business_id', saleData.business_id)
          .eq('created_at', saleData.created_at)
          .limit(1);

        if (existing && existing.length > 0) {
          serverSaleId = existing[0].id;
          await offlineDb.sales.update(id, { server_sale_id: serverSaleId });
        }
      }

      if (!serverSaleId) {
        const { data, error } = await supabase
          .from('sales')
          .insert([saleData])
          .select()
          .single();

        if (error) {
          const action = await markFailed(error.message);
          if (action === 'stop') return uploaded;
          continue;
        }

        serverSaleId = data.id;
        await offlineDb.sales.update(id, { server_sale_id: serverSaleId });
      }

      // 2. Create the items (skipped if they are already there)
      if (items && items.length > 0) {
        const { data: existingItems } = await supabase
          .from('sale_items')
          .select('id')
          .eq('sale_id', serverSaleId)
          .limit(1);

        const alreadyHasItems = existingItems && existingItems.length > 0;

        if (!alreadyHasItems) {
          const saleItemsPayload = items.map((item) => ({
            sale_id: serverSaleId,
            product_id: item.product_id,
            product_name: item.product_name,
            quantity: item.quantity,
            unit_price: item.unit_price,
            cost_price: item.cost_price || 0,
            total_price: item.unit_price * item.quantity,
          }));

          const { error: itemsError } = await supabase
            .from('sale_items')
            .insert(saleItemsPayload);

          if (itemsError) {
            const action = await markFailed(itemsError.message);
            if (action === 'stop') return uploaded;
            continue;
          }
        }
      }

      // 3. Everything uploaded, so remove it from the device
      await offlineDb.sales.delete(id);
      uploaded++;
    }
  } catch (err) {
    console.error('Error syncing sales:', err);
  }
  return uploaded;
}

// Tell the screens (sales list, products) to refresh after sales were uploaded
function announceUpload(count) {
  if (count > 0) window.dispatchEvent(new Event('smartbiz:synced'));
}

export function useNetworkSync() {
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [isSyncing, setIsSyncing] = useState(false);

  // Prevents two uploads running at the same time
  const isRunningRef = useRef(false);

  // Only the sales part, used for the automatic retries
  const retrySales = useCallback(async () => {
    if (!navigator.onLine || isRunningRef.current) return;
    isRunningRef.current = true;
    try {
      announceUpload(await syncSales());
    } finally {
      isRunningRef.current = false;
    }
  }, []);

  const syncAllOfflineData = useCallback(async () => {
    if (!navigator.onLine) return;
    if (isRunningRef.current) return;

    isRunningRef.current = true;
    setIsSyncing(true);

    const syncTable = async (tableName) => {
      try {
        const allItems = await offlineDb[tableName].toArray();
        
        // Only records marked synced: 0 are waiting to upload.
        // Records downloaded from the server (synced: 1 or no flag) must stay on the device.
        const pendingItems = allItems.filter(
          (item) => item.synced === 0 || item.synced === false
        );

        for (const item of pendingItems) {
          const { 
            id, 
            synced, 
            categories, 
            category,   
            products,   
            ...payload 
          } = item;
          
          if (typeof id === 'string' && (id.startsWith('offline_') || id.startsWith('temp_'))) {
            delete payload.id;
          }

          let response;

          // Products use upsert to resolve duplicate SKU conflicts gracefully
          if (tableName === 'products') {
            response = await supabase
              .from(tableName)
              .upsert([payload], { onConflict: 'business_id,sku' })
              .select();
          } else {
            response = await supabase.from(tableName).insert([payload]).select();
          }

          if (!response.error) {
            await offlineDb[tableName].delete(id);
          } else {
            // Fallback: If upsert fails on a unique constraint, delete local duplicate to clear sync loop
            if (response.error.code === '23505') {
              console.warn(`Removing duplicate local item from ${tableName} (ID: ${id}) to resolve unique constraint conflict.`);
              await offlineDb[tableName].delete(id);
            } else {
              console.error(`Supabase sync error on ${tableName}:`, response.error.message);
            }
          }
        }
      } catch (err) {
        console.error(`Error syncing table ${tableName}:`, err);
      }
    };

    try {
      const productsUploaded = await syncProducts();
      const servicesUploaded = await syncServices();
      await syncTable('expenses');
      const salesUploaded = await syncSales();
      announceUpload(productsUploaded + servicesUploaded + salesUploaded);
    } finally {
      isRunningRef.current = false;
      setIsSyncing(false);
    }
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      syncAllOfflineData();
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    const handleVisible = () => {
      if (document.visibilityState === 'visible') retrySales();
    };

    // The "Upload now" button in the banner asks for an upload
    const handleSyncNow = () => {
      syncAllOfflineData();
    };

    if (navigator.onLine) {
      syncAllOfflineData();
    }

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisible);
    window.addEventListener('smartbiz:sync-now', handleSyncNow);
    const timer = setInterval(retrySales, RETRY_EVERY_MS);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisible);
      window.removeEventListener('smartbiz:sync-now', handleSyncNow);
      clearInterval(timer);
    };
  }, [syncAllOfflineData, retrySales]);

  return { isOnline, isSyncing, triggerSync: syncAllOfflineData };
}
