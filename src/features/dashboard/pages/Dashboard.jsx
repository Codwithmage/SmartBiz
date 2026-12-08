import { useState, useEffect, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import supabase from "../../../supabase/SupabaseClient";
import { subscribeToPushNotifications } from "../../../utils/pushNotifications";
import { offlineDb } from "../../../db/offlineDb";
import { applyPendingSales } from "../../../offline/stock";
import { useAuth } from "../../../context/AuthContext";
import { useBusiness } from "../../../context/BusinessContext";

const isWaiting = (row) => row?.synced === 0 || row?.synced === false;

const TIMEFRAMES = [
  { key: "daily", label: "Today" },
  { key: "weekly", label: "Last 7 days" },
  { key: "monthly", label: "This month" },
];

function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

// Small building blocks used by the page
function Card({ children, className = "" }) {
  return <div className={`rounded-xl border bg-white p-4 shadow-sm sm:p-5 ${className}`}>{children}</div>;
}

function SectionTitle({ title, right }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <h3 className="text-base font-bold text-gray-900">{title}</h3>
      {right}
    </div>
  );
}

export default function Dashboard() {
  const navigate = useNavigate();
  const { user, role } = useAuth();
  const { business } = useBusiness();

  // Business details and the logged-in user come from the app itself (no extra downloads, works offline)
  const businessInfo = business;
  const currentUserId = user?.id || null;
  const canManage = role === "OWNER" || role === "MANAGER";

  const [dataLoaded, setDataLoaded] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [timeframe, setTimeframe] = useState("monthly");
  const [pushStatus, setPushStatus] = useState("");

  // Raw state from database
  const [sales, setSales] = useState([]);
  const [services, setServices] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [products, setProducts] = useState([]);

  // End-of-Day Summary State
  const [dailySummary, setDailySummary] = useState(null);
  const [loadingSummary, setLoadingSummary] = useState(false);

  // Handler for subscribing to push notifications
  const handleEnablePush = useCallback(async () => {
    if (!currentUserId || !businessInfo?.id) return;
    setPushStatus("Enabling...");
    try {
      await subscribeToPushNotifications(currentUserId, businessInfo.id);
      setPushStatus("Active");
    } catch (err) {
      console.error("Failed to enable push:", err);
      setPushStatus("Failed");
    }
  }, [currentUserId, businessInfo?.id]);

  // Automatically attempt push subscription when user & business are ready
  useEffect(() => {
    if (currentUserId && businessInfo?.id) {
      subscribeToPushNotifications(currentUserId, businessInfo.id);
    }
  }, [currentUserId, businessInfo?.id]);

  // 2. Load the numbers. To save data:
  //    - only this month / last 7 days of sales and expenses are downloaded (all the dashboard shows)
  //    - only the tables that changed are downloaded again
  //    When there is no internet, the copy saved on the device is used instead.
  const fetchDashboardData = useCallback(async (bizId, tables = ["sales", "services", "expenses", "products"]) => {
    if (!bizId) return;

    const wanted = new Set(tables);
    const online = navigator.onLine;

    // Start of this month or 7 days ago, whichever is earlier
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(now.getDate() - 7);
    sevenDaysAgo.setHours(0, 0, 0, 0);
    const sinceDate = startOfMonth < sevenDaysAgo ? startOfMonth : sevenDaysAgo;
    const since = sinceDate.toISOString();

    const fromDevice = async (table) =>
      (await offlineDb[table].toArray()).filter((r) => String(r.business_id) === String(bizId));

    const jobs = [];

    if (wanted.has("sales")) {
      jobs.push(
        (async () => {
          let serverRows = null;
          if (online) {
            const res = await supabase
              .from("sales")
              .select("*, sale_items(*)")
              .eq("business_id", bizId)
              .gte("created_at", since)
              .order("created_at", { ascending: false });
            if (res.error) console.error("Sales error:", res.error.message);
            else serverRows = res.data || [];
          }

          const device = await fromDevice("sales");

          // Sales made offline that have not uploaded yet
          const waiting = device
            .filter(isWaiting)
            .map((s) => ({ ...s, sale_items: s.sale_items || s.items || [] }));

          const base =
            serverRows ??
            device.filter((s) => !isWaiting(s) && new Date(s.created_at) >= sinceDate);

          setSales(
            [...waiting, ...base].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
          );
        })()
      );
    }

    if (wanted.has("services")) {
      jobs.push(
        (async () => {
          let rows = null;
          if (online) {
            const res = await supabase
              .from("services")
              .select("*")
              .eq("business_id", bizId)
              .order("created_at", { ascending: false });
            if (res.error) console.error("Services error:", res.error.message);
            else rows = res.data || [];
          }

          const device = await fromDevice("services");
          const waiting = device.filter(isWaiting);
          const base = rows ?? device.filter((s) => !isWaiting(s));
          setServices([...waiting, ...base].filter((s) => s.is_active !== false));
        })()
      );
    }

    if (wanted.has("expenses")) {
      jobs.push(
        (async () => {
          let rows = null;
          if (online) {
            const res = await supabase
              .from("expenses")
              .select("*")
              .eq("business_id", bizId)
              .gte("created_at", since);
            if (res.error) console.error("Expenses error:", res.error.message);
            else rows = res.data || [];
          }

          const device = await fromDevice("expenses");
          const waiting = device.filter(isWaiting);
          const base = rows ?? device.filter((e) => !isWaiting(e));
          setExpenses([...waiting, ...base]);
        })()
      );
    }

    if (wanted.has("products")) {
      jobs.push(
        (async () => {
          let rows = null;
          if (online) {
            const res = await supabase
              .from("products")
              .select("*")
              .eq("business_id", bizId)
              .or("is_active.is.null,is_active.eq.true"); // hide removed (archived) products
            if (res.error) console.error("Products error:", res.error.message);
            else rows = res.data || [];
          }

          const device = await fromDevice("products");
          const waiting = device.filter(isWaiting);
          const base = rows ?? device.filter((p) => !isWaiting(p) && p.is_active !== false);

          // Take away stock already sold offline but not uploaded yet
          setProducts(await applyPendingSales([...waiting, ...base]));
        })()
      );
    }

    try {
      await Promise.all(jobs);
    } catch (err) {
      console.error("Fetch data error:", err);
      setErrorMessage("Some numbers could not be loaded. Showing what is available.");
    } finally {
      setDataLoaded(true);
    }
  }, []);

  // 3. Realtime Listener attached ONLY after the business is known.
  //    Changes are collected for a few seconds and downloaded together, once,
  //    and never while the app is in the background.
  useEffect(() => {
    const bizId = businessInfo?.id;
    if (!bizId) return;

    fetchDashboardData(bizId);

    const changed = new Set();
    let timer = null;

    const refreshChanged = () => {
      timer = null;
      if (document.visibilityState === "hidden" || !navigator.onLine) return; // try again later
      const tables = [...changed];
      changed.clear();
      if (tables.length > 0) fetchDashboardData(bizId, tables);
    };

    const markChanged = (table) => {
      changed.add(table);
      if (timer) clearTimeout(timer);
      timer = setTimeout(refreshChanged, 3000);
    };

    const onBackToApp = () => {
      if (document.visibilityState === "visible" && changed.size > 0) refreshChanged();
    };

    // When the internet returns, or offline work was uploaded, refresh everything once
    const refreshAll = () => fetchDashboardData(bizId);

    document.addEventListener("visibilitychange", onBackToApp);
    window.addEventListener("online", refreshAll);
    window.addEventListener("smartbiz:synced", refreshAll);

    const channel = supabase
      .channel(`realtime-dashboard-${bizId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "sales", filter: `business_id=eq.${bizId}` }, () => markChanged("sales"))
      .on("postgres_changes", { event: "*", schema: "public", table: "sale_items" }, () => markChanged("sales"))
      .on("postgres_changes", { event: "*", schema: "public", table: "services", filter: `business_id=eq.${bizId}` }, () => markChanged("services"))
      .on("postgres_changes", { event: "*", schema: "public", table: "expenses", filter: `business_id=eq.${bizId}` }, () => markChanged("expenses"))
      .on("postgres_changes", { event: "*", schema: "public", table: "products", filter: `business_id=eq.${bizId}` }, () => markChanged("products"))
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onBackToApp);
      window.removeEventListener("online", refreshAll);
      window.removeEventListener("smartbiz:synced", refreshAll);
      supabase.removeChannel(channel);
    };
  }, [businessInfo?.id, fetchDashboardData]);

  // Lookup map for catalog products
  const productMap = useMemo(() => {
    const map = new Map();
    products.forEach((p) => map.set(p.id, p));
    return map;
  }, [products]);

  // Catalog service IDs and Names lookup sets
  const { serviceSet, serviceNameSet } = useMemo(() => {
    const idSet = new Set();
    const nameSet = new Set();
    services.forEach((s) => {
      if (s.id) idSet.add(String(s.id));
      if (s.name) nameSet.add(String(s.name).trim().toLowerCase());
      if (s.title) nameSet.add(String(s.title).trim().toLowerCase());
      if (s.service_name) nameSet.add(String(s.service_name).trim().toLowerCase());
    });
    return { serviceSet: idSet, serviceNameSet: nameSet };
  }, [services]);

  // Service classifier logic
  const checkIfService = useCallback(
    (item) => {
      if (!item) return false;

      // Explicit boolean check
      if (item.is_service === true || item.is_service === "true") return true;

      // Type/category field checks
      const typeStr = String(
        item.item_type || item.type || item.category || item.sale_type || item.kind || ""
      ).toLowerCase();
      if (
        typeStr === "service" ||
        typeStr === "services" ||
        typeStr === "service_fee" ||
        typeStr === "service_charge"
      ) {
        return true;
      }

      // Explicit service ID check
      if (item.service_id) return true;

      // ID lookup against service catalog
      const possibleId = String(item.product_id || item.item_id || item.id || "");
      if (possibleId && serviceSet.has(possibleId)) return true;

      // Name / Title lookup against service catalog
      const possibleName = String(
        item.item_name || item.name || item.title || item.product_name || item.description || ""
      ).trim().toLowerCase();
      if (possibleName && serviceNameSet.has(possibleName)) return true;

      return false;
    },
    [serviceSet, serviceNameSet]
  );

  // EOD Summary Calculation
  const handleFetchDailySummary = useCallback(async () => {
    if (!businessInfo?.id) return;
    setLoadingSummary(true);

    try {
      let rpcSummary = { total_revenue: 0, net_profit: 0, total_sales_count: 0, new_debts: 0 };

      if (navigator.onLine) {
        const { data, error } = await supabase.rpc("get_daily_business_summary", {
          p_business_id: businessInfo.id,
        });
        if (!error && data && data.length > 0) {
          rpcSummary = data[0];
        }
      }

      const todayStr = new Date().toISOString().split("T")[0];
      const todayLocalDateStr = new Date().toLocaleDateString();
      let pendingOfflineRevenue = 0;
      let pendingOfflineProfit = 0;
      let pendingOfflineCount = 0;

      try {
        const localSales = await offlineDb.sales
          .where({ business_id: businessInfo.id })
          .toArray();

        const todaysUnsyncedSales = localSales.filter((sale) => {
          const isUnsynced = sale.synced === 0 || sale.synced === false;
          const saleDate = sale.created_at || sale.date;
          if (!saleDate) return false;
          const formattedSaleDate = new Date(saleDate).toISOString().split("T")[0];
          return isUnsynced && formattedSaleDate === todayStr;
        });

        todaysUnsyncedSales.forEach((sale) => {
          const rawAmount = Number(sale.total_amount || sale.amount || sale.unit_price || 0);
          const discount = Number(sale.discount_amount || 0);
          const amount = Math.max(0, rawAmount - discount);
          const cost = Number(sale.cost_price || 0);
          const qty = Number(sale.quantity || 1);

          pendingOfflineRevenue += amount;
          pendingOfflineProfit += amount - cost * qty;
          pendingOfflineCount += 1;
        });
      } catch (dexieErr) {
        console.error("Dexie read error during EOD:", dexieErr);
      }

      const todaysSalesFromState = sales.filter((s) => {
        if (isWaiting(s)) return false; // offline sales are counted separately below
        const d = s.created_at || s.date;
        if (!d) return false;
        return new Date(d).toLocaleDateString() === todayLocalDateStr;
      }).length;

      const rpcCount =
        rpcSummary.total_sales_count ??
        rpcSummary.sales_count ??
        rpcSummary.total_sales ??
        rpcSummary.count ??
        0;

      const fallbackCount = todaysSalesFromState + pendingOfflineCount;
      // Sales made offline are not on the server yet, so they are added to the server count
      const finalCount = Number(rpcCount) > 0 ? Number(rpcCount) + pendingOfflineCount : fallbackCount;

      setDailySummary({
        ...rpcSummary,
        total_revenue: Number(rpcSummary.total_revenue || 0) + pendingOfflineRevenue,
        net_profit: Number(rpcSummary.net_profit || 0) + pendingOfflineProfit,
        total_sales_count: finalCount,
      });
    } catch (err) {
      console.error("Failed to fetch daily summary:", err.message);
    } finally {
      setLoadingSummary(false);
    }
  }, [businessInfo?.id, sales]);

  useEffect(() => {
    if (businessInfo?.id) {
      handleFetchDailySummary();
    }
  }, [businessInfo?.id, handleFetchDailySummary]);

  // Metrics calculation based on selected timeframe
  const metrics = useMemo(() => {
    const now = new Date();

    const isWithinTimeframe = (record) => {
      const rawDate = record?.created_at || record?.date || record?.sales_date || record?.created_date;
      if (!rawDate) return false;
      const date = new Date(rawDate);
      if (isNaN(date.getTime())) return false;

      if (timeframe === "daily") {
        return date.toDateString() === now.toDateString();
      } else if (timeframe === "weekly") {
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(now.getDate() - 7);
        return date >= sevenDaysAgo;
      } else if (timeframe === "monthly") {
        return (
          date.getMonth() === now.getMonth() &&
          date.getFullYear() === now.getFullYear()
        );
      }
      return true;
    };

    const filteredSales = sales.filter((s) => isWithinTimeframe(s));
    const filteredExpenses = expenses.filter((e) => isWithinTimeframe(e));

    let totalProductSales = 0;
    let totalServicesRevenue = 0;
    let totalServicesProfitFromCart = 0;

    filteredSales.forEach((sale) => {
      const discount = Number(sale.discount_amount || 0);
      const rawTotal = Number(
        sale.total_amount || sale.amount || sale.total || sale.price || sale.unit_price || sale.subtotal || 0
      );
      const actualSaleAmount = Math.max(0, (sale.total_amount !== undefined ? Number(sale.total_amount) : rawTotal - discount));

      if (sale.sale_items && Array.isArray(sale.sale_items) && sale.sale_items.length > 0) {
        let saleSubtotal = 0;
        
        sale.sale_items.forEach((item) => {
          const itemAmount = Number(
            item.total_price || item.amount || (Number(item.price || item.unit_price || 0) * Number(item.quantity || 1)) || 0
          );
          saleSubtotal += itemAmount;

          if (checkIfService(item)) {
            totalServicesRevenue += itemAmount;
            const itemCost = Number(item.cost_price || item.cost || 0) * Number(item.quantity || 1);
            totalServicesProfitFromCart += (itemAmount - itemCost);
          } else {
            totalProductSales += itemAmount;
          }
        });

        if (discount > 0 && saleSubtotal > 0) {
          totalProductSales = Math.max(0, totalProductSales - discount);
        }
      } else {
        if (checkIfService(sale)) {
          totalServicesRevenue += actualSaleAmount;
          const saleCost = Number(sale.cost_price || sale.cost || 0) * Number(sale.quantity || 1);
          totalServicesProfitFromCart += (actualSaleAmount - saleCost);
        } else {
          totalProductSales += actualSaleAmount;
        }
      }
    });

    const totalSales = totalProductSales + totalServicesRevenue;

    const totalExpenses = filteredExpenses.reduce(
      (acc, expense) => acc + Number(expense.amount || expense.total || expense.cost || 0),
      0
    );

    const grossProductProfit = filteredSales.reduce((acc, sale) => {
      if (checkIfService(sale)) return acc;

      const discount = Number(sale.discount_amount || 0);

      if (sale.sale_items && Array.isArray(sale.sale_items) && sale.sale_items.length > 0) {
        const saleItemsProfit = sale.sale_items.reduce((itemAcc, item) => {
          if (checkIfService(item)) return itemAcc;

          const product = productMap.get(item.product_id);
          const qty = Number(item.quantity || item.qty || 1);
          const itemAmount = Number(
            item.total_price || item.amount || (Number(item.unit_price || item.price || 0) * qty)
          );
          const unitCost = Number(item.cost_price || item.cost || product?.cost_price || 0);

          return itemAcc + (itemAmount - unitCost * qty);
        }, 0);

        return acc + (saleItemsProfit - discount);
      }

      const product = productMap.get(sale.product_id);
      const qty = Number(sale.quantity || sale.qty || 1);
      const rawSaleAmount = Number(sale.amount || sale.total_amount || sale.total || sale.unit_price || 0);
      const actualSaleAmount = sale.total_amount !== undefined ? Number(sale.total_amount) : Math.max(0, rawSaleAmount - discount);
      const unitCost = Number(sale.cost_price || sale.cost || product?.cost_price || 0);

      return acc + (actualSaleAmount - unitCost * qty);
    }, 0);

    const netProfit = grossProductProfit + totalServicesProfitFromCart - totalExpenses;

    // Sales in this period that are not fully paid
    const unpaidSales = filteredSales.filter((s) =>
      ["OUTSTANDING", "PARTIAL", "UNPAID"].includes(String(s.payment_status || "").toUpperCase())
    );
    const unpaidAmount = unpaidSales.reduce(
      (acc, s) =>
        acc +
        Number(
          s.balance_due ?? Math.max(0, Number(s.total_amount || 0) - Number(s.amount_paid || 0))
        ),
      0
    );

    return {
      totalSales,
      totalProductSales,
      totalServicesRevenue,
      totalExpenses,
      grossProductProfit,
      netProfit,
      unpaidCount: unpaidSales.length,
      unpaidAmount,
    };
  }, [sales, expenses, timeframe, productMap, checkIfService]);

  // Stock levels: a product is "low" at its own reorder level (or 5 if none is set)
  const { outOfStockProducts, lowStockProducts } = useMemo(() => {
    const active = products.filter((p) => p.is_active !== false);
    const qtyOf = (p) => Number(p.stock_quantity ?? p.quantity ?? 0);
    const limitOf = (p) => (Number(p.reorder_level) > 0 ? Number(p.reorder_level) : 5);

    return {
      outOfStockProducts: active.filter((p) => qtyOf(p) <= 0),
      lowStockProducts: active
        .filter((p) => qtyOf(p) > 0 && qtyOf(p) <= limitOf(p))
        .sort((a, b) => qtyOf(a) - qtyOf(b)),
    };
  }, [products]);

  const stockValue = useMemo(
    () =>
      products
        .filter((p) => p.is_active !== false)
        .reduce(
          (acc, p) => acc + Number(p.stock_quantity ?? p.quantity ?? 0) * Number(p.cost_price || 0),
          0
        ),
    [products]
  );

  const currencySymbol =
    businessInfo?.currency === "NGN" || !businessInfo?.currency
      ? "₦"
      : businessInfo.currency + " ";

  const money = (value) => `${currencySymbol}${Number(value || 0).toLocaleString()}`;
  const periodLabel = TIMEFRAMES.find((t) => t.key === timeframe)?.label || "";
  const businessName = businessInfo?.business_name || businessInfo?.name || "Your business";

  const recentSales = useMemo(() => sales.slice(0, 6), [sales]);

  const productShare =
    metrics.totalSales > 0 ? Math.round((metrics.totalProductSales / metrics.totalSales) * 100) : 0;

  // Things the owner should look at
  const attention = [];
  if (outOfStockProducts.length > 0) {
    attention.push({
      tone: "red",
      text: `${outOfStockProducts.length} ${outOfStockProducts.length === 1 ? "product is" : "products are"} out of stock`,
      path: "/inventory/products",
    });
  }
  if (lowStockProducts.length > 0) {
    attention.push({
      tone: "amber",
      text: `${lowStockProducts.length} ${lowStockProducts.length === 1 ? "product is" : "products are"} running low`,
      path: "/inventory/products",
    });
  }
  if (metrics.unpaidCount > 0) {
    attention.push({
      tone: "amber",
      text: `${metrics.unpaidCount} unpaid ${metrics.unpaidCount === 1 ? "sale" : "sales"} (${money(metrics.unpaidAmount)} owed, ${periodLabel.toLowerCase()})`,
      path: "/sales",
    });
  }

  const toneClass = {
    red: "border-red-200 bg-red-50 text-red-800",
    amber: "border-amber-200 bg-amber-50 text-amber-800",
  };

  const quickActions = [
    { label: "New Sale", icon: "🛒", path: "/sales", primary: true, show: true },
    { label: "Add Product", icon: "📦", path: "/inventory/add", show: canManage },
    { label: "Add Barcodes", icon: "📷", path: "/inventory/barcodes", show: canManage },
    { label: "Add Expense", icon: "🧾", path: "/expenses", show: canManage },
    { label: "Reports", icon: "📈", path: "/reports", show: canManage },
  ].filter((a) => a.show);

  if (!businessInfo || !dataLoaded) {
    return (
      <div className="mx-auto max-w-7xl space-y-4 p-3 sm:p-6">
        <div className="h-16 animate-pulse rounded-xl bg-gray-200" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="h-28 animate-pulse rounded-xl bg-gray-200" />
          <div className="h-28 animate-pulse rounded-xl bg-gray-200" />
          <div className="h-28 animate-pulse rounded-xl bg-gray-200" />
        </div>
        <p className="text-center text-sm text-gray-500">Loading your business numbers...</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-3 sm:p-6">
      {errorMessage && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-600">
          {errorMessage}
        </div>
      )}

      {/* 1. Welcome and period */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <p className="text-sm text-gray-500">
            {getGreeting()} · {new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
          </p>
          <h2 className="text-2xl font-bold text-gray-900 sm:text-3xl">{businessName}</h2>
        </div>

        <div className="inline-flex self-start rounded-lg border bg-gray-100 p-1 sm:self-auto">
          {TIMEFRAMES.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTimeframe(t.key)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-all ${
                timeframe === t.key ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-900"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* 2. Quick actions */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {quickActions.map((action) => (
          <button
            key={action.path}
            type="button"
            onClick={() => navigate(action.path)}
            className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-3 text-sm font-semibold transition ${
              action.primary
                ? "col-span-2 border-blue-600 bg-blue-600 text-white shadow-sm hover:bg-blue-700 sm:col-span-1"
                : "bg-white text-gray-800 hover:bg-gray-50"
            }`}
          >
            <span className="text-lg">{action.icon}</span>
            {action.label}
          </button>
        ))}
      </div>

      {/* 3. Needs attention */}
      <Card>
        <SectionTitle title="Needs your attention" />
        {attention.length === 0 ? (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-800">
            Everything looks good. Stock is healthy and no sales are unpaid. ✓
          </p>
        ) : (
          <div className="space-y-2">
            {attention.map((item) => (
              <button
                key={item.text}
                type="button"
                onClick={() => navigate(item.path)}
                className={`flex w-full items-center justify-between gap-3 rounded-lg border p-3 text-left text-sm font-medium ${toneClass[item.tone]}`}
              >
                <span>{item.text}</span>
                <span className="text-xs font-semibold underline">View</span>
              </button>
            ))}
          </div>
        )}
      </Card>

      {/* 4. Today at a glance */}
      <div className="rounded-xl bg-slate-900 p-4 text-white shadow-md sm:p-5">
        <div className="mb-4 flex items-center justify-between border-b border-slate-700 pb-3">
          <h3 className="text-sm font-bold text-blue-300">Today so far</h3>
          <button
            type="button"
            onClick={handleFetchDailySummary}
            disabled={loadingSummary}
            className="rounded-md bg-slate-800 px-3 py-1 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            {loadingSummary ? "Updating..." : "Refresh"}
          </button>
        </div>

        {!dailySummary ? (
          <p className="text-sm text-slate-400">Calculating today&apos;s numbers...</p>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <p className="text-xs text-slate-400">Revenue</p>
              <p className="mt-1 text-xl font-bold">{money(dailySummary.total_revenue)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Profit</p>
              <p
                className={`mt-1 text-xl font-bold ${
                  Number(dailySummary.net_profit || 0) >= 0 ? "text-emerald-400" : "text-rose-400"
                }`}
              >
                {money(dailySummary.net_profit)}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Sales made</p>
              <p className="mt-1 text-xl font-bold text-amber-300">
                {dailySummary.total_sales_count || 0}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-400">New debts</p>
              <p className="mt-1 text-xl font-bold text-rose-300">{money(dailySummary.new_debts)}</p>
            </div>
          </div>
        )}
      </div>

      {/* 5. Performance for the chosen period */}
      <div>
        <h3 className="mb-3 text-base font-bold text-gray-900">
          Performance · <span className="text-blue-600">{periodLabel}</span>
        </h3>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <Card>
            <p className="text-xs font-semibold uppercase text-gray-500">Money in (revenue)</p>
            <p className="mt-2 text-2xl font-bold text-gray-900 sm:text-3xl">{money(metrics.totalSales)}</p>
            <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-gray-100">
              <div className="bg-blue-500" style={{ width: `${productShare}%` }} />
              <div className="bg-violet-400" style={{ width: `${metrics.totalSales > 0 ? 100 - productShare : 0}%` }} />
            </div>
            <p className="mt-2 text-xs text-gray-500">
              <span className="font-semibold text-blue-600">Products {money(metrics.totalProductSales)}</span>
              {" · "}
              <span className="font-semibold text-violet-600">Services {money(metrics.totalServicesRevenue)}</span>
            </p>
          </Card>

          <Card>
            <p className="text-xs font-semibold uppercase text-gray-500">Money out (expenses)</p>
            <p className="mt-2 text-2xl font-bold text-rose-600 sm:text-3xl">{money(metrics.totalExpenses)}</p>
            <p className="mt-3 text-xs text-gray-500">Rent, transport, supplies and other costs you recorded.</p>
          </Card>

          <div
            className={`rounded-xl border p-4 shadow-sm sm:p-5 ${
              metrics.netProfit >= 0 ? "border-emerald-200 bg-emerald-50" : "border-red-200 bg-red-50"
            }`}
          >
            <p className="text-xs font-semibold uppercase text-gray-600">What you kept (net profit)</p>
            <p
              className={`mt-2 text-2xl font-bold sm:text-3xl ${
                metrics.netProfit >= 0 ? "text-emerald-700" : "text-red-700"
              }`}
            >
              {money(metrics.netProfit)}
            </p>
            <p className="mt-3 text-xs text-gray-600">
              Profit on products {money(metrics.grossProductProfit)}, plus services, minus expenses.
            </p>
          </div>
        </div>
      </div>

      {/* 6. Recent sales and stock alerts */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <SectionTitle
            title="Recent sales"
            right={
              <button
                type="button"
                onClick={() => navigate("/sales")}
                className="text-xs font-semibold text-blue-600 hover:underline"
              >
                See all
              </button>
            }
          />
          {recentSales.length === 0 ? (
            <div className="py-6 text-center">
              <p className="text-sm text-gray-500">No sales in this period yet.</p>
              <button
                type="button"
                onClick={() => navigate("/sales")}
                className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
              >
                Make your first sale
              </button>
            </div>
          ) : (
            <div className="divide-y">
              {recentSales.map((sale) => {
                const when = sale.created_at || sale.date;
                const itemCount = (sale.sale_items || sale.items || []).length;
                const status = String(sale.payment_status || "PAID").toUpperCase();
                const isUnpaid = ["OUTSTANDING", "PARTIAL", "UNPAID"].includes(status);

                return (
                  <div key={sale.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-gray-900">
                        {sale.customer_name || "Walk-in customer"}
                      </p>
                      <p className="text-xs text-gray-500">
                        {when
                          ? new Date(when).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) +
                            " · " + new Date(when).toLocaleDateString()
                          : "Recently added"}
                        {itemCount > 0 ? ` · ${itemCount} ${itemCount === 1 ? "item" : "items"}` : ""}
                      </p>
                      {isWaiting(sale) && (
                        <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          Waiting to upload
                        </span>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-bold text-gray-900">
                        {money(sale.total_amount || sale.amount || sale.unit_price || 0)}
                      </p>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          isUnpaid ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-700"
                        }`}
                      >
                        {isUnpaid ? status.charAt(0) + status.slice(1).toLowerCase() : "Paid"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <Card>
          <SectionTitle
            title="Stock alerts"
            right={
              <button
                type="button"
                onClick={() => navigate("/inventory/products")}
                className="text-xs font-semibold text-blue-600 hover:underline"
              >
                Open products
              </button>
            }
          />
          {outOfStockProducts.length === 0 && lowStockProducts.length === 0 ? (
            <p className="py-6 text-center text-sm text-gray-500">All products are adequately stocked.</p>
          ) : (
            <div className="max-h-80 divide-y overflow-y-auto">
              {[...outOfStockProducts, ...lowStockProducts].slice(0, 12).map((prod) => {
                const qty = Number(prod.stock_quantity ?? prod.quantity ?? 0);
                return (
                  <div key={prod.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <span className="truncate font-medium text-gray-900">{prod.name || prod.title}</span>
                    <span
                      className={`shrink-0 rounded px-2.5 py-1 text-xs font-bold ${
                        qty <= 0 ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {qty <= 0 ? "Out of stock" : `${qty} left`}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      {/* 7. Business snapshot and notifications */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <SectionTitle title="Inventory snapshot" />
          <div className="grid grid-cols-3 gap-3 text-center">
            <div>
              <p className="text-xl font-bold text-gray-900">{products.length.toLocaleString()}</p>
              <p className="text-xs text-gray-500">Products</p>
            </div>
            <div>
              <p className="text-xl font-bold text-gray-900">{services.length.toLocaleString()}</p>
              <p className="text-xs text-gray-500">Services</p>
            </div>
            <div>
              <p className="text-xl font-bold text-gray-900">{money(stockValue)}</p>
              <p className="text-xs text-gray-500">Stock value (cost)</p>
            </div>
          </div>
        </Card>

        <Card className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-bold text-gray-900">Weekly report notifications</p>
            <p className="text-xs text-gray-500">Get your weekly business summary on this device.</p>
          </div>
          <button
            type="button"
            onClick={handleEnablePush}
            className="shrink-0 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
          >
            🔔 {pushStatus === "Active" ? "Notifications on" : pushStatus || "Turn on"}
          </button>
        </Card>
      </div>
    </div>
  );
}
