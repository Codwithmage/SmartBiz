import { useEffect, useState } from "react";
import supabase from "../../../supabase/SupabaseClient";
import { useBusiness } from "../../../context/BusinessContext";
import { saveCache, readCache } from "../../../offline/cache";

const CACHE_MINUTES = 30; // results are reused for 30 minutes to save data

export default function InventoryAnalytics() {
  const { business } = useBusiness();
  const [loading, setLoading] = useState(true);
  const [bestSellers, setBestSellers] = useState([]);
  const [deadStock, setDeadStock] = useState([]);
  const [totalCapitalTiedUp, setTotalCapitalTiedUp] = useState(0);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!business?.id) return;

    const cacheKey = `analytics:${business.id}`;

    const applyResult = (result) => {
      setBestSellers(result.bestSellers || []);
      setDeadStock(result.deadStock || []);
      setTotalCapitalTiedUp(result.totalCapitalTiedUp || 0);
      setUpdatedAt(result.at || null);
    };

    async function fetchAnalytics() {
      // Reuse the saved result if it is recent (or if there is no internet)
      const cached = readCache(cacheKey);
      const isFresh = cached && Date.now() - cached.at < CACHE_MINUTES * 60 * 1000;

      if (cached && (isFresh || !navigator.onLine)) {
        applyResult(cached);
        setLoading(false);
        return;
      }

      if (!navigator.onLine) {
        setLoading(false);
        return;
      }

      setLoading(true);

      try {
        const sixtyDaysAgo = new Date();
        sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60);

        // 1. Fetch All Active Products for THIS Business
        const { data: products, error: prodError } = await supabase
          .from("products")
          .select("id, name, quantity, cost_price, selling_price")
          .eq("business_id", business.id)
          .or("is_active.is.null,is_active.eq.true"); // hide removed (archived) products

        if (prodError) throw prodError;

        if (!products || products.length === 0) {
          const empty = { bestSellers: [], deadStock: [], totalCapitalTiedUp: 0, at: Date.now() };
          saveCache(cacheKey, empty);
          applyResult(empty);
          setLoading(false);
          return;
        }

        // 2. Fetch the items sold in the last 60 days with ONE small request
        //    (no long list of product IDs in the address)
        const { data: salesRows, error: salesError } = await supabase
          .from("sales")
          .select("sale_items(product_id, quantity, unit_price)")
          .eq("business_id", business.id)
          .gte("created_at", sixtyDaysAgo.toISOString());

        if (salesError) throw salesError;

        const salesItems = (salesRows || []).flatMap((sale) => sale.sale_items || []);

        // 3. Sales activity per product
        const salesStats = {};
        salesItems.forEach((item) => {
          const pid = item.product_id;
          if (!pid) return;
          const product = products.find((p) => p.id === pid);

          if (!salesStats[pid]) {
            salesStats[pid] = { totalSold: 0, revenue: 0, profit: 0 };
          }

          const qty = Number(item.quantity || 0);
          const price = Number(item.unit_price || 0);
          const cost = Number(product?.cost_price || 0);

          salesStats[pid].totalSold += qty;
          salesStats[pid].revenue += qty * price;
          salesStats[pid].profit += qty * (price - cost);
        });

        // 4. Best sellers (top units sold in the last 60 days)
        const bestSellerList = products
          .map((prod) => {
            const cost = Number(prod.cost_price || 0);
            const selling = Number(prod.selling_price || 0);
            const margin = selling > 0 ? (((selling - cost) / selling) * 100).toFixed(0) : 0;

            return {
              ...prod,
              unitsSold: salesStats[prod.id]?.totalSold || 0,
              totalProfit: salesStats[prod.id]?.profit || 0,
              margin,
            };
          })
          .filter((p) => p.unitsSold > 0)
          .sort((a, b) => b.unitsSold - a.unitsSold)
          .slice(0, 5);

        // 5. Dead stock (in stock, no sales in the last 60 days)
        let totalTiedCapital = 0;
        const deadStockList = products
          .filter((prod) => {
            const hasStock = Number(prod.quantity || 0) > 0;
            const recentSales = salesStats[prod.id]?.totalSold || 0;
            return hasStock && recentSales === 0;
          })
          .map((prod) => {
            const tiedCapital = Number(prod.quantity || 0) * Number(prod.cost_price || 0);
            totalTiedCapital += tiedCapital;
            return { ...prod, tiedCapital };
          })
          .sort((a, b) => b.tiedCapital - a.tiedCapital);

        const result = {
          bestSellers: bestSellerList,
          deadStock: deadStockList,
          totalCapitalTiedUp: totalTiedCapital,
          at: Date.now(),
        };
        saveCache(cacheKey, result);
        applyResult(result);
      } catch (err) {
        console.error("Failed to load inventory analytics:", err);
      } finally {
        setLoading(false);
      }
    }

    fetchAnalytics();
  }, [business?.id, refreshKey]);

  // "Refresh" forgets the saved result and downloads fresh numbers
  const handleRefresh = () => {
    if (business?.id) saveCache(`analytics:${business.id}`, null);
    setRefreshKey((key) => key + 1);
  };

  if (loading) return <div className="p-4 text-gray-500">Calculating inventory metrics...</div>;

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-end gap-3 text-xs text-gray-500">
        {updatedAt && (
          <span>
            Updated {new Date(updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          </span>
        )}
        <button
          type="button"
          onClick={handleRefresh}
          className="font-semibold text-blue-600 hover:underline"
        >
          Refresh
        </button>
      </div>

      {/* Capital Summary Banner */}
      <div className="rounded-xl bg-amber-50 border border-amber-200 p-5 flex items-center justify-between">
        <div>
          <h3 className="font-bold text-amber-900 text-lg">Dead Stock Capital Alert</h3>
          <p className="text-xs text-amber-700">Cash tied up in items with no sales in 60+ days.</p>
        </div>
        <div className="text-right">
          <span className="text-2xl font-black text-amber-900">
            ₦{totalCapitalTiedUp.toLocaleString()}
          </span>
          <p className="text-xs font-semibold text-amber-700">{deadStock.length} stagnant items</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Best Sellers Card */}
        <div className="rounded-xl border bg-white p-5 shadow-sm">
          <h3 className="font-bold text-gray-900 text-lg mb-4 flex items-center gap-2">
            🔥 Best Sellers <span className="text-xs font-normal text-gray-500">(Last 60 Days)</span>
          </h3>

          {bestSellers.length === 0 ? (
            <p className="text-sm text-gray-500">No sales recorded yet.</p>
          ) : (
            <div className="space-y-3">
              {bestSellers.map((item) => (
                <div key={item.id} className="flex items-center justify-between border-b pb-2 text-sm">
                  <div>
                    <p className="font-semibold text-gray-800">{item.name}</p>
                    <span className="text-xs text-green-600 font-medium">{item.margin}% Profit Margin</span>
                  </div>
                  <div className="text-right">
                    <p className="font-bold text-gray-900">{item.unitsSold} sold</p>
                    <p className="text-xs text-gray-500">₦{item.totalProfit.toLocaleString()} profit</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Dead Stock Card */}
        <div className="rounded-xl border bg-white p-5 shadow-sm">
          <h3 className="font-bold text-gray-900 text-lg mb-4 flex items-center gap-2">
            ⚠️ Dead Stock Risk <span className="text-xs font-normal text-gray-500">(0 sales in 60+ days)</span>
          </h3>

          {deadStock.length === 0 ? (
            <p className="text-sm text-gray-500">Great job! No dead stock detected.</p>
          ) : (
            <div className="space-y-3">
              {deadStock.map((item) => (
                <div key={item.id} className="flex items-center justify-between border-b pb-2 text-sm">
                  <div>
                    <p className="font-semibold text-gray-800">{item.name}</p>
                    <span className="text-xs text-gray-500">{item.quantity} units sitting in store</span>
                  </div>
                  <div className="text-right">
                    <p className="font-bold text-red-600">₦{item.tiedCapital.toLocaleString()}</p>
                    <span className="text-xs text-gray-400">Tied capital</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}