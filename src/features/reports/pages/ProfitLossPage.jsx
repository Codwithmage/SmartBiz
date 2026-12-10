import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import supabase from "../../../supabase/SupabaseClient";
import { useBusiness } from "../../../context/BusinessContext";
import { formatCurrency } from "../../../utils/currencyUtils";

// Print rules: only the statement is printed (not the menu, buttons or top bar)
const PRINT_CSS = `
@media print {
  @page { size: A4; margin: 14mm; }
  body * { visibility: hidden !important; }
  #pl-print, #pl-print * { visibility: visible !important; }
  #pl-print { position: absolute; left: 0; top: 0; width: 100%; box-shadow: none !important; border: none !important; }
}
`;

const UNPAID_STATUSES = ["OUTSTANDING", "PARTIAL", "UNPAID"];

const monthValue = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;

// Download every row, 1000 at a time (the database sends at most 1000 rows per request)
async function fetchAllRows(buildQuery) {
  const pageSize = 1000;
  const all = [];
  let from = 0;

  while (true) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) return { data: all, error };
    all.push(...(data || []));
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }

  return { data: all, error: null };
}

function Row({ label, value, bold = false, indent = false, muted = false, negative = false }) {
  return (
    <div
      className={`flex items-baseline justify-between gap-4 py-1.5 text-sm ${
        bold ? "font-bold text-gray-900" : muted ? "text-gray-500" : "text-gray-700"
      }`}
    >
      <span className={indent ? "pl-4" : ""}>{label}</span>
      <span className={`whitespace-nowrap ${negative ? "text-red-600" : ""}`}>{value}</span>
    </div>
  );
}

export default function ProfitLossPage() {
  const navigate = useNavigate();
  const { business } = useBusiness();
  const currency = business?.currency || "NGN";
  const money = (value) => formatCurrency(Number(value || 0), currency);

  const [month, setMonth] = useState(monthValue(new Date()));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState({ sales: [], expenses: [], categoryNames: {}, costMap: {} });

  const [year, monthNumber] = month.split("-").map(Number);
  const monthStart = new Date(year, monthNumber - 1, 1);
  const monthEnd = new Date(year, monthNumber, 1); // first moment of the next month
  const monthTitle = monthStart.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const isCurrentMonth = month === monthValue(new Date());

  useEffect(() => {
    if (!business?.id) return;

    let cancelled = false;

    async function load() {
      if (!navigator.onLine) {
        setError("You are offline. The profit and loss statement needs internet.");
        return;
      }

      setLoading(true);
      setError("");

      const startDay = `${month}-01`;
      const lastDay = new Date(year, monthNumber, 0).getDate();
      const endDay = `${month}-${String(lastDay).padStart(2, "0")}`;

      const [salesRes, expensesRes, categoriesRes, productsRes] = await Promise.all([
        fetchAllRows(() =>
          supabase
            .from("sales")
            .select("*, sale_items(product_id, quantity, unit_price, cost_price)")
            .eq("business_id", business.id)
            .gte("created_at", monthStart.toISOString())
            .lt("created_at", monthEnd.toISOString())
            .order("created_at", { ascending: false })
            .order("id", { ascending: true })
        ),
        fetchAllRows(() =>
          supabase
            .from("expenses")
            .select("*")
            .eq("business_id", business.id)
            .gte("date", startDay)
            .lte("date", endDay)
            .order("date", { ascending: false })
            .order("id", { ascending: true })
        ),
        supabase.from("expense_categories").select("id, name").eq("business_id", business.id),
        // Only the cost of each product (including removed products) is needed
        fetchAllRows(() =>
          supabase
            .from("products")
            .select("id, cost_price")
            .eq("business_id", business.id)
            .order("id", { ascending: true })
        ),
      ]);

      if (cancelled) return;

      if (salesRes.error || expensesRes.error) {
        setError("The statement could not be loaded. Check your internet and try again.");
        setLoading(false);
        return;
      }

      const categoryNames = {};
      (categoriesRes.data || []).forEach((c) => {
        categoryNames[c.id] = c.name;
      });

      const costMap = {};
      (productsRes.data || []).forEach((p) => {
        costMap[p.id] = Number(p.cost_price || 0);
      });

      setData({
        sales: salesRes.data,
        expenses: expensesRes.data,
        categoryNames,
        costMap,
      });
      setLoading(false);
    }

    load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business?.id, month]);

  const statement = useMemo(() => {
    let productGross = 0;
    let serviceGross = 0;
    let otherGross = 0;
    let netRevenue = 0;
    let cogs = 0;
    let itemsWithoutCost = 0;
    let unpaid = 0;

    data.sales.forEach((sale) => {
      const total = Number(sale.total_amount || 0);
      netRevenue += total;

      const items = sale.sale_items || [];
      if (items.length === 0) {
        otherGross += total; // older sales saved without item details
      } else {
        items.forEach((item) => {
          const qty = Number(item.quantity || 0);
          const line = qty * Number(item.unit_price || 0);

          if (item.product_id) {
            productGross += line;
            const cost =
              Number(item.cost_price) > 0
                ? Number(item.cost_price)
                : Number(data.costMap[item.product_id] || 0);
            if (!cost) itemsWithoutCost += 1;
            cogs += qty * cost;
          } else {
            serviceGross += line;
          }
        });
      }

      if (UNPAID_STATUSES.includes(String(sale.payment_status || "").toUpperCase())) {
        unpaid += Number(
          sale.balance_due ?? Math.max(0, total - Number(sale.amount_paid || 0))
        );
      }
    });

    const grossSales = productGross + serviceGross + otherGross;
    const discounts = grossSales - netRevenue;
    const grossProfit = netRevenue - cogs;

    const byCategory = {};
    let totalExpenses = 0;
    data.expenses.forEach((expense) => {
      const amount = Number(expense.amount || 0);
      totalExpenses += amount;

      const name =
        data.categoryNames[expense.category_id] ||
        (typeof expense.category === "string" && !data.categoryNames[expense.category]
          ? expense.category
          : data.categoryNames[expense.category]) ||
        "General";
      byCategory[name] = (byCategory[name] || 0) + amount;
    });

    const expenseRows = Object.entries(byCategory)
      .map(([name, amount]) => ({ name, amount }))
      .sort((a, b) => b.amount - a.amount);

    const netProfit = grossProfit - totalExpenses;

    return {
      salesCount: data.sales.length,
      productGross,
      serviceGross,
      otherGross,
      grossSales,
      discounts,
      netRevenue,
      cogs,
      grossProfit,
      grossMargin: netRevenue > 0 ? (grossProfit / netRevenue) * 100 : 0,
      expenseRows,
      totalExpenses,
      netProfit,
      netMargin: netRevenue > 0 ? (netProfit / netRevenue) * 100 : 0,
      unpaid,
      itemsWithoutCost,
    };
  }, [data]);

  const goToMonth = (offset) => {
    const next = new Date(year, monthNumber - 1 + offset, 1);
    if (next > new Date()) return;
    setMonth(monthValue(next));
  };

  const businessName = business?.business_name || business?.name || "My Business";

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-3 sm:p-6">
      <style>{PRINT_CSS}</style>

      {/* Controls (not printed) */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <button
            type="button"
            onClick={() => navigate("/reports")}
            className="text-xs font-semibold text-blue-600 hover:underline"
          >
            ← Back to Reports
          </button>
          <h1 className="text-2xl font-bold text-gray-900">Profit &amp; Loss Statement</h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => goToMonth(-1)}
            className="rounded-lg border bg-white px-3 py-2 text-sm font-semibold hover:bg-gray-50"
          >
            ‹
          </button>
          <input
            type="month"
            value={month}
            max={monthValue(new Date())}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
            className="rounded-lg border bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="button"
            onClick={() => goToMonth(1)}
            disabled={isCurrentMonth}
            className="rounded-lg border bg-white px-3 py-2 text-sm font-semibold hover:bg-gray-50 disabled:opacity-40"
          >
            ›
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            disabled={loading || !!error}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
          >
            🖨️ Print / Save as PDF
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>
      )}

      {loading && (
        <div className="rounded-lg border bg-white p-8 text-center text-sm text-gray-500">
          Preparing your statement...
        </div>
      )}

      {/* The statement (this is what gets printed) */}
      {!loading && !error && (
        <div id="pl-print" className="rounded-xl border bg-white p-6 shadow-sm sm:p-8">
          <div className="border-b pb-4 text-center">
            <h2 className="text-xl font-bold text-gray-900">{businessName}</h2>
            {(business?.address || business?.phone) && (
              <p className="mt-0.5 text-xs text-gray-500">
                {[business?.address, business?.phone].filter(Boolean).join(" • ")}
              </p>
            )}
            <p className="mt-3 text-base font-semibold text-gray-900">Profit &amp; Loss Statement</p>
            <p className="text-sm text-gray-600">For the month of {monthTitle}</p>
          </div>

          {/* Revenue */}
          <section className="mt-5">
            <h3 className="border-b pb-1 text-xs font-bold uppercase tracking-wide text-gray-500">Revenue</h3>
            <Row label="Product sales" value={money(statement.productGross)} indent />
            <Row label="Service sales" value={money(statement.serviceGross)} indent />
            {statement.otherGross > 0 && (
              <Row label="Other sales (no item details)" value={money(statement.otherGross)} indent />
            )}
            {Math.abs(statement.discounts) >= 0.5 && (
              <Row
                label="Less: discounts and adjustments"
                value={`(${money(Math.abs(statement.discounts))})`}
                indent
                muted
              />
            )}
            <div className="border-t">
              <Row label="Net revenue" value={money(statement.netRevenue)} bold />
            </div>
          </section>

          {/* Cost of goods sold */}
          <section className="mt-4">
            <h3 className="border-b pb-1 text-xs font-bold uppercase tracking-wide text-gray-500">
              Cost of goods sold
            </h3>
            <Row label="Cost of products sold" value={`(${money(statement.cogs)})`} indent />
            <div className="border-t">
              <Row label="Gross profit" value={money(statement.grossProfit)} bold />
              <Row
                label="Gross margin"
                value={`${statement.grossMargin.toFixed(1)}%`}
                muted
                indent
              />
            </div>
          </section>

          {/* Expenses */}
          <section className="mt-4">
            <h3 className="border-b pb-1 text-xs font-bold uppercase tracking-wide text-gray-500">
              Operating expenses
            </h3>
            {statement.expenseRows.length === 0 ? (
              <Row label="No expenses recorded this month" value={money(0)} indent muted />
            ) : (
              statement.expenseRows.map((row) => (
                <Row key={row.name} label={row.name} value={money(row.amount)} indent />
              ))
            )}
            <div className="border-t">
              <Row label="Total expenses" value={`(${money(statement.totalExpenses)})`} bold />
            </div>
          </section>

          {/* Net profit */}
          <section className="mt-4 rounded-lg bg-gray-50 p-3">
            <Row
              label={statement.netProfit >= 0 ? "NET PROFIT" : "NET LOSS"}
              value={money(statement.netProfit)}
              bold
              negative={statement.netProfit < 0}
            />
            <Row label="Net margin" value={`${statement.netMargin.toFixed(1)}%`} muted />
          </section>

          {/* Extra information */}
          <section className="mt-5 border-t pt-3 text-xs text-gray-500">
            <p>
              Based on {statement.salesCount} {statement.salesCount === 1 ? "sale" : "sales"} recorded this
              month.
              {statement.unpaid > 0 &&
                ` Net revenue includes ${money(statement.unpaid)} of credit sales not yet paid.`}
            </p>
            {statement.itemsWithoutCost > 0 && (
              <p className="mt-1 text-amber-700">
                Note: {statement.itemsWithoutCost} sold {statement.itemsWithoutCost === 1 ? "item has" : "items have"} no
                cost price, so profit may be higher than the real figure. Add cost prices to your products.
              </p>
            )}
            <p className="mt-1">
              Cost of products sold uses the cost price saved with each sale, or the product&apos;s current cost
              price when none was saved.
            </p>
            <p className="mt-3">
              Prepared on {new Date().toLocaleDateString()} with Smart Biz.
            </p>

            <div className="mt-8 grid grid-cols-2 gap-8 text-center">
              <div className="border-t pt-1">Prepared by</div>
              <div className="border-t pt-1">Approved by</div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
