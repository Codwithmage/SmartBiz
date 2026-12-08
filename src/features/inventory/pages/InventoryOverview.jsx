import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useInventory } from "../context/InventoryContext";
import { useBusiness } from "../../../context/BusinessContext";
import { useSales } from "../../sales/context/SalesContext";

// Current stock of a product (the same number the Sales page uses)
const qtyOf = (p) => Number(p.stock_quantity ?? p.quantity ?? p.initial_quantity ?? 0);
// A product is "low" at its own reorder level, or at 5 if none is set
const limitOf = (p) => (Number(p.reorder_level) > 0 ? Number(p.reorder_level) : 5);

function timeAgo(value) {
  const seconds = Math.floor((Date.now() - new Date(value).getTime()) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} ${days === 1 ? "day" : "days"} ago`;
  return new Date(value).toLocaleDateString();
}

function InventoryOverview() {
  const navigate = useNavigate();
  const { business } = useBusiness();
  const {
    products,
    categories,
    loadingProducts,
    loadingCategories,
    loadProducts,
    loadCategories,
  } = useInventory();
  const { sales, loadSales } = useSales();

  const businessId = business?.id;
  const currency = business?.currency;
  const currencySymbol = !currency || currency === "NGN" ? "₦" : `${currency} `;
  const money = (value) => `${currencySymbol}${Number(value || 0).toLocaleString()}`;

  const [tab, setTab] = useState("restock"); // restock | activity
  const [copied, setCopied] = useState(false);

  // Load the latest data. Products are only downloaded again if they are older than 5 minutes
  // and the sales list only downloads what is new (saves data).
  useEffect(() => {
    if (businessId) {
      loadProducts(businessId, { maxAgeMs: 5 * 60 * 1000 });
      loadCategories(businessId);
      loadSales(businessId);
    }
  }, [businessId, loadProducts, loadCategories, loadSales]);

  const totalProducts = products.length;
  const totalCategories = categories.length;

  // Products that need to be bought again
  const restockList = useMemo(() => {
    return products
      .filter((p) => qtyOf(p) <= limitOf(p))
      .map((p) => {
        const qty = qtyOf(p);
        const target = Math.max(limitOf(p) * 2, 10);
        return { ...p, qty, suggested: Math.max(1, target - qty) };
      })
      .sort((a, b) => a.qty - b.qty);
  }, [products]);

  const outOfStockCount = restockList.filter((p) => p.qty <= 0).length;

  const costValue = useMemo(
    () => products.reduce((sum, p) => sum + qtyOf(p) * Number(p.cost_price || 0), 0),
    [products]
  );
  const retailValue = useMemo(
    () => products.reduce((sum, p) => sum + qtyOf(p) * Number(p.selling_price || 0), 0),
    [products]
  );

  // Recent stock movements: items sold (stock out) and new products added (stock in), last 14 days
  const activity = useMemo(() => {
    const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
    const rows = [];

    (sales || []).forEach((sale) => {
      if (!sale.created_at || new Date(sale.created_at).getTime() < cutoff) return;
      const waiting = sale.synced === 0 || sale.synced === false;

      (sale.sale_items || sale.items || []).forEach((item, index) => {
        if (!item.product_id) return; // services do not use stock
        const product = products.find((p) => p.id === item.product_id);
        rows.push({
          key: `out-${sale.id}-${index}`,
          type: "out",
          name: item.product_name || product?.name || "Product",
          qty: Number(item.quantity || 0),
          when: sale.created_at,
          waiting,
        });
      });
    });

    products.forEach((p) => {
      if (!p.created_at || new Date(p.created_at).getTime() < cutoff) return;
      if (Number(p.initial_quantity || 0) <= 0) return;
      rows.push({
        key: `in-${p.id}`,
        type: "in",
        name: p.name,
        qty: Number(p.initial_quantity),
        when: p.created_at,
        waiting: p.synced === 0 || p.synced === false,
      });
    });

    return rows.sort((a, b) => new Date(b.when) - new Date(a.when)).slice(0, 15);
  }, [sales, products]);

  // A shopping list that can be copied or sent on WhatsApp
  const shoppingListText = () => {
    const name = business?.business_name || business?.name || "My shop";
    const lines = restockList.map(
      (p) => `- ${p.name}: have ${p.qty}, buy about ${p.suggested}`
    );
    return `Restock list - ${name} (${new Date().toLocaleDateString()})\n${lines.join("\n")}`;
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shoppingListText());
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch (err) {
      console.error("Could not copy the list:", err);
    }
  };

  const handleWhatsApp = () => {
    window.open(`https://wa.me/?text=${encodeURIComponent(shoppingListText())}`, "_blank");
  };

  // Newest products added
  const recentProducts = [...products]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 5);

  const isLoading = (loadingProducts || loadingCategories) && products.length === 0;

  if (isLoading) {
    return (
      <div className="p-6 text-center text-gray-500 font-medium">
        Loading inventory overview...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Inventory Overview</h1>
        <p className="text-gray-600 mt-1">
          Monitor your products, stock levels, and what needs to be bought.
        </p>
      </div>

      {/* Metric Cards Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border bg-white p-5 shadow-sm">
          <p className="text-sm font-medium text-gray-500">Total Products</p>
          <p className="mt-2 text-3xl font-bold text-gray-900">{totalProducts}</p>
        </div>

        <div className="rounded-xl border bg-white p-5 shadow-sm">
          <p className="text-sm font-medium text-gray-500">Categories</p>
          <p className="mt-2 text-3xl font-bold text-gray-900">{totalCategories}</p>
        </div>

        <div
          className={`rounded-xl border p-5 shadow-sm ${
            restockList.length > 0 ? "border-amber-200 bg-amber-50" : "bg-white"
          }`}
        >
          <p className="text-sm font-medium text-gray-500">Needs Restocking</p>
          <p className="mt-2 text-3xl font-bold text-gray-900">{restockList.length}</p>
          <p className="mt-1 text-xs text-gray-500">{outOfStockCount} out of stock</p>
        </div>

        <div className="rounded-xl border bg-white p-5 shadow-sm">
          <p className="text-sm font-medium text-gray-500">Stock Value (at cost)</p>
          <p className="mt-2 text-3xl font-bold text-gray-900">{money(costValue)}</p>
          <p className="mt-1 text-xs text-gray-500">Worth {money(retailValue)} when sold</p>
        </div>
      </div>

      {/* Content Section */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Recently Added Products */}
        <div className="rounded-xl border bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold text-gray-900 mb-4">Recently Added Products</h2>
          {recentProducts.length === 0 ? (
            <div className="py-6 text-center">
              <p className="text-sm text-gray-500">You have not added any products yet.</p>
              <button
                type="button"
                onClick={() => navigate("/inventory/add")}
                className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
              >
                Add your first product
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-gray-100">
              {recentProducts.map((product) => (
                <li key={product.id} className="py-3 flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-gray-900">{product.name}</p>
                    <p className="text-xs text-gray-500">
                      In stock: {qtyOf(product)} {product.unit || ""}
                    </p>
                  </div>
                  <span className="text-sm font-semibold text-gray-700">
                    {money(product.selling_price)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Restocking and stock activity */}
        <div className="rounded-xl border bg-white p-5 shadow-sm">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-gray-900">Stock</h2>
            <div className="flex rounded-md bg-gray-100 p-0.5 text-xs">
              {[
                { key: "restock", label: `Needs restocking (${restockList.length})` },
                { key: "activity", label: "Recent activity" },
              ].map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setTab(item.key)}
                  className={`rounded px-3 py-1.5 font-medium ${
                    tab === item.key
                      ? "bg-white text-gray-900 shadow-sm"
                      : "text-gray-600 hover:text-gray-900"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {tab === "restock" && (
            <>
              {restockList.length === 0 ? (
                <p className="py-6 text-center text-sm text-gray-500">
                  All products are adequately stocked. ✓
                </p>
              ) : (
                <>
                  <ul className="max-h-72 divide-y divide-gray-100 overflow-y-auto">
                    {restockList.map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-gray-900">{p.name}</p>
                          <p className="text-xs text-gray-500">Buy about {p.suggested} {p.unit || ""}</p>
                        </div>
                        <span
                          className={`shrink-0 rounded px-2.5 py-1 text-xs font-bold ${
                            p.qty <= 0 ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {p.qty <= 0 ? "Out of stock" : `${p.qty} left`}
                        </span>
                      </li>
                    ))}
                  </ul>

                  <div className="mt-4 flex flex-wrap gap-2 border-t pt-3">
                    <button
                      type="button"
                      onClick={handleWhatsApp}
                      className="rounded-lg bg-green-600 px-3 py-2 text-xs font-semibold text-white hover:bg-green-700"
                    >
                      Send list on WhatsApp
                    </button>
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="rounded-lg border px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                    >
                      {copied ? "Copied ✓" : "Copy list"}
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {tab === "activity" && (
            <>
              {activity.length === 0 ? (
                <p className="py-6 text-center text-sm text-gray-500">
                  No stock movement in the last 14 days.
                </p>
              ) : (
                <ul className="max-h-80 divide-y divide-gray-100 overflow-y-auto">
                  {activity.map((row) => (
                    <li key={row.key} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-gray-900">{row.name}</p>
                        <p className="text-xs text-gray-500">
                          {timeAgo(row.when)}
                          {row.waiting ? " · waiting to upload" : ""}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded px-2.5 py-1 text-xs font-bold ${
                          row.type === "out" ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-700"
                        }`}
                      >
                        {row.type === "out" ? `Sold ${row.qty}` : `Added ${row.qty}`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-xs text-gray-400">
                Shows items sold and new products added. Changes made by editing a product are not listed.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default InventoryOverview;
