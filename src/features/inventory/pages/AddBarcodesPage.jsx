import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import supabase from "../../../supabase/SupabaseClient";
import { offlineDb } from "../../../db/offlineDb";
import { useBusiness } from "../../../context/BusinessContext";
import { useInventory } from "../context/InventoryContext";
import { useBarcodeScanner, playBeep } from "../../../hooks/useBarcodeScanner";
import BarcodeCameraScanner from "../../../components/scanner/BarcodeCameraScanner";
import { formatCurrency } from "../../../utils/currencyUtils";
import { normalizeBarcode } from "../../../utils/barcode";

const normalize = normalizeBarcode;

function AddBarcodesPage() {
  const navigate = useNavigate();
  const { business } = useBusiness();
  const { products, loadProducts } = useInventory();

  const businessId = business?.id;
  const currency = business?.currency || "NGN";

  const [filter, setFilter] = useState("MISSING"); // MISSING | ALL
  const [search, setSearch] = useState("");
  const [currentId, setCurrentId] = useState(null);
  const [manualCode, setManualCode] = useState("");
  const [saving, setSaving] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [message, setMessage] = useState(null);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const savingRef = useRef(false);

  // Load products (only downloads again if the list is older than 5 minutes)
  useEffect(() => {
    if (businessId) loadProducts(businessId, { maxAgeMs: 5 * 60 * 1000 });
  }, [businessId, loadProducts]);

  // Online / offline status
  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  // Hide the message after a short time
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), 3000);
    return () => clearTimeout(timer);
  }, [message]);

  const missing = useMemo(() => (products || []).filter((p) => !p.barcode), [products]);
  const withBarcodeCount = (products || []).length - missing.length;
  const total = (products || []).length;

  const visible = useMemo(() => {
    const base = filter === "MISSING" ? missing : products || [];
    const query = search.trim().toLowerCase();
    return query ? base.filter((p) => p.name?.toLowerCase().includes(query)) : base;
  }, [filter, missing, products, search]);

  const current = (products || []).find((p) => p.id === currentId) || null;

  // Automatically pick the first product that has no barcode
  useEffect(() => {
    if (!current && missing.length > 0) setCurrentId(missing[0].id);
  }, [current, missing]);

  const fail = (text) => {
    playBeep(false);
    setMessage({ type: "error", text });
  };

  // The next product without a barcode after the current one
  const findNextId = () => {
    const index = missing.findIndex((p) => p.id === currentId);
    if (index >= 0) {
      return missing[index + 1]?.id ?? missing.find((p) => p.id !== currentId)?.id ?? null;
    }
    return missing[0]?.id ?? null;
  };

  const saveBarcode = async (rawCode) => {
    const code = String(rawCode || "").trim();
    if (!code) return;

    if (!current) {
      fail("Choose a product first.");
      return;
    }
    if (savingRef.current) return;

    if (!navigator.onLine) {
      fail("You are offline. Connect to the internet to save barcodes.");
      return;
    }

    // One barcode can belong to only one product
    const usedBy = (products || []).find(
      (p) => p.id !== current.id && normalize(p.barcode) === normalize(code)
    );
    if (usedBy) {
      fail(`This barcode is already used by "${usedBy.name}".`);
      return;
    }

    savingRef.current = true;
    setSaving(true);

    const { error } = await supabase
      .from("products")
      .update({ barcode: code })
      .eq("id", current.id)
      .eq("business_id", businessId);

    savingRef.current = false;
    setSaving(false);

    if (error) {
      console.error("Save barcode error:", error);
      fail(error.message || "The barcode could not be saved.");
      return;
    }

    // Update the copy on the device and refresh the list without downloading everything again
    const updatedOnDevice = await offlineDb.products.update(current.id, { barcode: code });
    if (updatedOnDevice === 0) {
      await loadProducts(businessId);
    } else {
      await loadProducts(businessId, { localOnly: true });
    }

    const nextId = findNextId();
    playBeep(true);
    setMessage({ type: "success", text: `Saved barcode for ${current.name}` });
    setManualCode("");
    setCurrentId(nextId);
  };

  const skipProduct = () => {
    const nextId = findNextId();
    if (nextId) setCurrentId(nextId);
  };

  // USB / Bluetooth scanner works anywhere on this page
  useBarcodeScanner((code) => saveBarcode(code));

  const progress = total > 0 ? Math.round((withBarcodeCount / total) * 100) : 0;

  return (
    <div className="mx-auto max-w-3xl space-y-5 px-2 sm:px-0">
      {cameraOpen && (
        <BarcodeCameraScanner
          keepOpen
          title={current ? `Scan the barcode of: ${current.name}` : "Scan a barcode"}
          onScan={saveBarcode}
          onClose={() => setCameraOpen(false)}
        />
      )}

      {message && (
        <div
          className={`no-print fixed left-1/2 top-4 z-[70] -translate-x-1/2 rounded-lg px-5 py-3 text-sm font-semibold text-white shadow-lg ${
            message.type === "success" ? "bg-green-600" : "bg-red-600"
          }`}
        >
          {message.text}
        </div>
      )}

      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 sm:text-3xl">Add Barcodes</h1>
          <p className="text-xs text-gray-500 sm:text-sm">
            Scan each product once so it can be found instantly when selling.
          </p>
        </div>
        <button
          onClick={() => navigate("/inventory/products")}
          className="rounded-lg border px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 sm:text-sm"
        >
          ← Products
        </button>
      </div>

      {!isOnline && (
        <div className="rounded-lg border border-amber-300 bg-amber-100 p-3 text-sm text-amber-900">
          You are offline. Barcodes can only be saved when you are connected to the internet.
        </div>
      )}

      {/* Progress */}
      <div className="rounded-xl border bg-white p-4 shadow-xs">
        <div className="flex items-center justify-between text-sm">
          <span className="font-semibold text-gray-800">
            {withBarcodeCount} of {total} products have barcodes
          </span>
          <span className="text-gray-500">{progress}%</span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-gray-100">
          <div className="h-full bg-green-500 transition-all" style={{ width: `${progress}%` }} />
        </div>
      </div>

      {total === 0 && (
        <div className="rounded-xl border bg-white p-8 text-center text-sm text-gray-500">
          You have no products yet. Add products first, then come back to add their barcodes.
        </div>
      )}

      {total > 0 && missing.length === 0 && filter === "MISSING" && (
        <div className="rounded-xl border border-green-200 bg-green-50 p-6 text-center">
          <p className="text-lg font-bold text-green-800">All your products have barcodes 🎉</p>
          <p className="mt-1 text-sm text-green-700">
            You can now scan any product on the Sales page.
          </p>
        </div>
      )}

      {/* Current product */}
      {current && (
        <div className="rounded-xl border-2 border-blue-300 bg-blue-50 p-4 sm:p-5">
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">
            Scan the barcode of this product
          </p>
          <h2 className="mt-1 text-xl font-bold text-gray-900">{current.name}</h2>
          <p className="mt-1 text-sm text-gray-600">
            {formatCurrency(Number(current.selling_price || 0), currency)}
            {" · "}Stock: {Number(current.quantity ?? current.initial_quantity ?? 0)}
            {current.categories?.name ? ` · ${current.categories.name}` : ""}
          </p>
          {current.barcode && (
            <p className="mt-1 text-sm text-gray-700">
              Current barcode: <span className="font-mono font-semibold">{current.barcode}</span>{" "}
              (scanning again will replace it)
            </p>
          )}

          <p className="mt-3 text-sm text-gray-700">
            Use your scanner now, or tap the camera button. You can also type the number.
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setCameraOpen(true)}
              className="rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
            >
              📷 Scan with camera
            </button>
            <button
              type="button"
              onClick={skipProduct}
              className="rounded-lg border bg-white px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50"
            >
              Skip →
            </button>
          </div>

          <div className="mt-3 flex gap-2">
            <input
              type="text"
              inputMode="numeric"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  saveBarcode(manualCode);
                }
              }}
              placeholder="Or type the barcode number"
              className="w-full rounded-lg border bg-white p-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <button
              type="button"
              onClick={() => saveBarcode(manualCode)}
              disabled={saving || !manualCode.trim()}
              className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
            >
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
        </div>
      )}

      {/* Product list */}
      {total > 0 && (
        <div className="rounded-xl border bg-white p-4 shadow-xs">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex rounded-md bg-gray-100 p-0.5 text-xs">
              {[
                { key: "MISSING", label: `Without barcode (${missing.length})` },
                { key: "ALL", label: `All products (${total})` },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilter(tab.key)}
                  className={`rounded px-3 py-1.5 font-medium ${
                    filter === tab.key
                      ? "bg-white text-gray-900 shadow-xs"
                      : "text-gray-600 hover:text-gray-900"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search product name..."
              className="rounded-lg border p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 sm:w-64"
            />
          </div>

          <ul className="mt-3 max-h-96 divide-y overflow-y-auto rounded-lg border">
            {visible.length === 0 && (
              <li className="p-4 text-center text-sm text-gray-500">No products to show.</li>
            )}
            {visible.map((product) => (
              <li key={product.id}>
                <button
                  type="button"
                  onClick={() => setCurrentId(product.id)}
                  className={`flex w-full items-center justify-between gap-3 p-3 text-left text-sm hover:bg-gray-50 ${
                    product.id === currentId ? "bg-blue-50" : ""
                  }`}
                >
                  <span className="font-medium text-gray-900">{product.name}</span>
                  {product.barcode ? (
                    <span className="font-mono text-xs text-green-700">✓ {product.barcode}</span>
                  ) : (
                    <span className="text-xs text-gray-400">No barcode</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default AddBarcodesPage;
