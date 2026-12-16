import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useBusiness } from "../../../context/BusinessContext";
import { useInventory } from "../context/InventoryContext";
import supabase from "../../../supabase/SupabaseClient";
import { normalizeBarcode } from "../../../utils/barcode";

const PAGE_SIZE = 30; // products shown at a time

// A product is "low" at its own reorder level, or at 5 if none is set
const qtyOf = (product) => Number(product.quantity ?? product.initial_quantity ?? 0);
const limitOf = (product) => (Number(product.reorder_level) > 0 ? Number(product.reorder_level) : 5);

function InventoryProducts() {
  const navigate = useNavigate();
  const { business } = useBusiness();
  const { products, loadingProducts, loadProducts } = useInventory();

  // State management
  const [restockingId, setRestockingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [editingProduct, setEditingProduct] = useState(null);
  const [editForm, setEditForm] = useState({
    name: "",
    sku: "",
    cost_price: "",
    selling_price: "",
    reorder_level: "",
    barcode: "",
  });
  const [savingEdit, setSavingEdit] = useState(false);

  // Search and filters
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [stockFilter, setStockFilter] = useState("ALL"); // ALL | LOW | OUT
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    if (!business) return;
    // Shows the saved list at once; downloads again only if it is older than 5 minutes
    loadProducts(business.id, { maxAgeMs: 5 * 60 * 1000 });
  }, [business, loadProducts]);

  // Start from the first page again whenever the search or a filter changes
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [search, categoryFilter, stockFilter]);

  const categoryNames = useMemo(() => {
    const names = new Set();
    products.forEach((product) => {
      if (product.categories?.name) names.add(product.categories.name);
    });
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [products]);

  const filteredProducts = useMemo(() => {
    const query = search.trim().toLowerCase();

    return products.filter((product) => {
      if (query) {
        const haystack = `${product.name || ""} ${product.sku || ""} ${product.barcode || ""}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }

      if (categoryFilter === "NONE" && product.categories?.name) return false;
      if (
        categoryFilter !== "ALL" &&
        categoryFilter !== "NONE" &&
        product.categories?.name !== categoryFilter
      ) {
        return false;
      }

      const qty = qtyOf(product);
      if (stockFilter === "OUT" && qty > 0) return false;
      if (stockFilter === "LOW" && !(qty > 0 && qty <= limitOf(product))) return false;

      return true;
    });
  }, [products, search, categoryFilter, stockFilter]);

  const visibleProducts = filteredProducts.slice(0, visibleCount);
  const hasFilters = search !== "" || categoryFilter !== "ALL" || stockFilter !== "ALL";

  // Quick Restock Action
  const handleRestock = async (product) => {
    const input = prompt(
      `Restock "${product.name}"\nCurrent Stock: ${product.quantity}\n\nEnter quantity to add:`
    );

    if (!input) return;
    const amountToAdd = Number(input);

    if (isNaN(amountToAdd) || amountToAdd <= 0) {
      alert("Please enter a valid positive number.");
      return;
    }

    try {
      setRestockingId(product.id);
      const newQuantity = Number(product.quantity || 0) + amountToAdd;

      const { error } = await supabase
        .from("products")
        .update({ quantity: newQuantity })
        .eq("id", product.id);

      if (error) throw error;

      alert(`Restocked! New quantity for "${product.name}" is ${newQuantity}.`);
      if (business?.id) loadProducts(business.id);
    } catch (err) {
      alert(`Failed to restock product: ${err.message}`);
    } finally {
      setRestockingId(null);
    }
  };

  // Open Edit Modal
  const openEditModal = (product) => {
    setEditingProduct(product);
    setEditForm({
      name: product.name || "",
      sku: product.sku || "",
      cost_price: product.cost_price || "",
      selling_price: product.selling_price || "",
      reorder_level: product.reorder_level ?? "",
      barcode: product.barcode || "",
    });
  };

  // Save Edited Product
  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editingProduct) return;

    // A barcode can belong to only one product
    const newBarcode = String(editForm.barcode || "").trim();
    if (newBarcode) {
      const usedBy = (products || []).find(
        (p) =>
          p.id !== editingProduct.id &&
          p.barcode &&
          normalizeBarcode(p.barcode) === normalizeBarcode(newBarcode)
      );
      if (usedBy) {
        alert(`This barcode is already used by "${usedBy.name}".`);
        return;
      }
    }

    try {
      setSavingEdit(true);
      const { error } = await supabase
        .from("products")
        .update({
          name: editForm.name,
          sku: editForm.sku,
          cost_price: parseFloat(editForm.cost_price) || 0,
          selling_price: parseFloat(editForm.selling_price) || 0,
          reorder_level: Math.max(0, parseInt(editForm.reorder_level, 10) || 0),
          barcode: newBarcode || null,
        })
        .eq("id", editingProduct.id);

      if (error) throw error;

      alert("Product updated successfully!");
      setEditingProduct(null);
      if (business?.id) loadProducts(business.id);
    } catch (err) {
      alert(`Failed to update product: ${err.message}`);
    } finally {
      setSavingEdit(false);
    }
  };

  // Soft Delete (Archive) Product Action
  const handleDelete = async (product) => {
    const confirmDelete = window.confirm(
      `Are you sure you want to remove "${product.name}" from your store?\n\nThis will safely archive the item without affecting historical sales or reports.`
    );

    if (!confirmDelete) return;

    try {
      setDeletingId(product.id);
      const { error } = await supabase
        .from("products")
        .update({ is_active: false }) // Soft Delete
        .eq("id", product.id);

      if (error) throw error;

      alert(`"${product.name}" has been removed from active inventory.`);
      if (business?.id) loadProducts(business.id);
    } catch (err) {
      alert(`Failed to remove product: ${err.message}`);
    } finally {
      setDeletingId(null);
    }
  };

  if (loadingProducts && products.length === 0) {
    return (
      <div className="flex items-center justify-center py-20">
        <h2 className="text-xl font-semibold text-gray-600">Loading Products...</h2>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Products</h1>
          <p className="text-xs sm:text-sm text-gray-500">Manage, edit, and restock your inventory.</p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => navigate("/inventory/barcodes")}
            className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs sm:text-sm font-semibold text-blue-700 hover:bg-blue-100 transition"
          >
            📷 Add Barcodes
          </button>
          <button
            onClick={() => navigate("/inventory/add")}
            className="rounded-lg bg-blue-600 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-blue-700 transition"
          >
            + Add Product
          </button>
        </div>
      </div>

      {/* Empty State vs Products Table */}
      {products.length === 0 ? (
        <div className="rounded-xl bg-white p-10 shadow text-center border">
          <h2 className="text-xl font-semibold text-gray-800">No Products Yet</h2>
          <p className="mt-2 text-sm text-gray-500">Your inventory is empty.</p>
        </div>
      ) : (
        <div className="rounded-xl bg-white shadow border overflow-hidden">
          {/* Search and filters */}
          <div className="flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-center">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, SKU or barcode..."
              className="w-full rounded-lg border px-3 py-2 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 sm:max-w-sm"
            />

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="rounded-lg border px-3 py-2 text-base sm:text-sm focus:outline-none"
            >
              <option value="ALL">All categories</option>
              {categoryNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              <option value="NONE">No category</option>
            </select>

            <select
              value={stockFilter}
              onChange={(e) => setStockFilter(e.target.value)}
              className="rounded-lg border px-3 py-2 text-base sm:text-sm focus:outline-none"
            >
              <option value="ALL">All stock levels</option>
              <option value="LOW">Low stock</option>
              <option value="OUT">Out of stock</option>
            </select>

            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setCategoryFilter("ALL");
                  setStockFilter("ALL");
                }}
                className="text-xs font-semibold text-blue-600 hover:underline"
              >
                Clear
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm min-w-[700px]">
              <thead className="bg-gray-50 border-b text-gray-600 uppercase text-xs font-semibold">
                <tr>
                  <th className="p-4">SKU</th>
                  <th className="p-4">Product</th>
                  <th className="p-4">Category</th>
                  <th className="p-4">Stock</th>
                  <th className="p-4">Cost Price</th>
                  <th className="p-4">Selling Price</th>
                  <th className="p-4 text-right">Actions</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-gray-100">
                {filteredProducts.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-sm text-gray-500">
                      No products match your search.
                    </td>
                  </tr>
                )}

                {visibleProducts.map((product) => (
                  <tr key={product.id} className="hover:bg-gray-50/50">
                    <td className="p-4 font-mono text-xs text-gray-500">
                      {product.sku || "-"}
                    </td>

                    <td className="p-4 font-medium text-gray-900">
                      {product.name}
                    </td>

                    <td className="p-4 text-gray-600">
                      {product.categories?.name ?? "-"}
                    </td>

                    <td className="p-4">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                          qtyOf(product) <= limitOf(product)
                            ? "bg-red-100 text-red-800"
                            : "bg-green-100 text-green-800"
                        }`}
                      >
                        {qtyOf(product)} in stock
                      </span>
                    </td>

                    <td className="p-4 font-medium text-gray-600">
                      ₦{Number(product.cost_price || 0).toLocaleString()}
                    </td>

                    <td className="p-4 font-semibold text-gray-900">
                      ₦{Number(product.selling_price || 0).toLocaleString()}
                    </td>

                    <td className="p-4 text-right space-x-2">
                      <button
                        onClick={() => handleRestock(product)}
                        disabled={restockingId === product.id}
                        className="rounded bg-gray-100 px-2.5 py-1 text-xs font-semibold text-blue-600 hover:bg-blue-50 border border-blue-200 transition disabled:opacity-50"
                      >
                        {restockingId === product.id ? "Updating..." : "+ Restock"}
                      </button>

                      <button
                        onClick={() => openEditModal(product)}
                        className="rounded bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 hover:bg-amber-100 border border-amber-200 transition"
                      >
                        ✏️ Edit
                      </button>

                      <button
                        onClick={() => handleDelete(product)}
                        disabled={deletingId === product.id}
                        className="rounded bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-600 hover:bg-red-100 border border-red-200 transition disabled:opacity-50"
                      >
                        {deletingId === product.id ? "Removing..." : "🗑️ Delete"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* How many are shown, and a button for the rest */}
          <div className="flex flex-col items-center gap-2 border-t p-4 text-sm text-gray-600 sm:flex-row sm:justify-between">
            <span>
              Showing {visibleProducts.length} of {filteredProducts.length}{" "}
              {filteredProducts.length === 1 ? "product" : "products"}
              {filteredProducts.length !== products.length ? ` (out of ${products.length})` : ""}
            </span>

            {visibleCount < filteredProducts.length && (
              <button
                type="button"
                onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
                className="rounded-lg border bg-white px-4 py-2 text-sm font-semibold text-blue-600 hover:bg-blue-50"
              >
                Show {Math.min(PAGE_SIZE, filteredProducts.length - visibleCount)} more
              </button>
            )}
          </div>
        </div>
      )}

      {/* Edit Product Modal */}
      {editingProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-lg p-6 w-full max-w-md shadow-lg">
            <h2 className="text-lg font-bold text-gray-900 mb-4">Edit Product</h2>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">Product Name</label>
                <input
                  type="text"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">SKU</label>
                <input
                  type="text"
                  value={editForm.sku}
                  onChange={(e) => setEditForm({ ...editForm, sku: e.target.value })}
                  className="w-full border rounded-md p-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">Cost Price (₦)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={editForm.cost_price}
                    onChange={(e) => setEditForm({ ...editForm, cost_price: e.target.value })}
                    className="w-full border rounded-md p-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">Selling Price (₦)</label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={editForm.selling_price}
                    onChange={(e) => setEditForm({ ...editForm, selling_price: e.target.value })}
                    className="w-full border rounded-md p-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">Reorder Level</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={editForm.reorder_level}
                    onChange={(e) => setEditForm({ ...editForm, reorder_level: e.target.value })}
                    placeholder="e.g. 10"
                    className="w-full border rounded-md p-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <p className="mt-1 text-[10px] text-gray-500">Warn me when stock reaches this number. 0 means 5.</p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">Barcode</label>
                  <input
                    type="text"
                    value={editForm.barcode}
                    onChange={(e) => setEditForm({ ...editForm, barcode: e.target.value })}
                    onKeyDown={(e) => {
                      // A scanner presses Enter after the barcode: do not save the form because of it
                      if (e.key === "Enter") e.preventDefault();
                    }}
                    placeholder="Click here, then scan"
                    className="w-full border rounded-md p-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <p className="mt-1 text-[10px] text-gray-500">Used to find the product when scanning.</p>
                </div>
              </div>

              <div className="flex justify-end space-x-3 pt-3 border-t">
                <button
                  type="button"
                  onClick={() => setEditingProduct(null)}
                  className="px-4 py-2 border rounded-md text-xs font-semibold text-gray-600 hover:bg-gray-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 bg-blue-600 text-white rounded-md text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
                >
                  {savingEdit ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default InventoryProducts;