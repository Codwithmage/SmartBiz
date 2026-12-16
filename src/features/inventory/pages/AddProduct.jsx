import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import ProductForm from "../components/ProductForm";

import { useInventory } from "../context/InventoryContext";
import { useNotification } from "../../notifications/context/NotificationContext";
import { useBusiness } from "../../../context/BusinessContext";
import { useAuth } from "../../../context/AuthContext";
import { normalizeBarcode } from "../../../utils/barcode";
import productInitialValues from "../utils/productInitialValues";

function AddProduct() {
  const navigate = useNavigate();

  const {
    categories,
    loadCategories,
    createProduct,
    creatingProduct,
    loadProducts,
  } = useInventory();

  const { business } = useBusiness();
  const { user } = useAuth();
  const { showNotification } = useNotification();

  const businessId = business?.id;

  // The form is emptied after each product so the next one can be added straight away
  const [formValues, setFormValues] = useState(productInitialValues);
  const [addedCount, setAddedCount] = useState(0);

  // Load categories automatically when businessId is available
  useEffect(() => {
    if (businessId) {
      loadCategories(businessId);
    }
  }, [businessId, loadCategories]);

  const handleSubmit = async (values) => {
    if (!businessId) {
      showNotification({
        type: "error",
        message: "Business ID is missing. Please refresh or select a business.",
      });
      return;
    }

    // Convert React form (camelCase) to Supabase columns (snake_case)
    const payload = {
      business_id: businessId,
      created_by: user?.id || null,
      category_id: values.categoryId || null,
      name: values.name?.trim(),
      description: values.description?.trim() || null,
      cost_price: Number(values.costPrice) || 0,
      selling_price: Number(values.sellingPrice) || 0,
      initial_quantity: Number(values.initialQuantity) || 0,
      reorder_level: Number(values.reorderLevel) || 0,
      unit: values.unit || "unit",
      barcode: values.barcode?.trim() || null,
      status: "ACTIVE",
    };

    // A product name and a barcode can each belong to only one product
    const existingProducts = await loadProducts(businessId, { maxAgeMs: 5 * 60 * 1000 });
    const sameName = (existingProducts || []).find(
      (p) => p.name && p.name.trim().toLowerCase() === payload.name.toLowerCase()
    );

    if (sameName) {
      showNotification({
        type: "error",
        message: `A product named "${sameName.name}" already exists. Use a different name.`,
      });
      return;
    }

    if (payload.barcode) {
      const used = (existingProducts || []).find(
        (p) =>
          p.barcode && normalizeBarcode(p.barcode) === normalizeBarcode(payload.barcode)
      );

      if (used) {
        showNotification({
          type: "error",
          message: `This barcode is already used by "${used.name}".`,
        });
        return;
      }
    }

    const { data: created, error } = await createProduct(payload);

    if (error) {
      showNotification({
        type: "error",
        message: error.message || "Failed to create product.",
      });
      return;
    }

    showNotification({
      type: "success",
      message:
        created?.synced === 0
          ? "Saved on this device. It will upload when the internet is back."
          : "Product created successfully.",
    });

    // Stay on this page for the next product (keeping the same category and unit)
    setAddedCount((count) => count + 1);
    setFormValues({
      ...productInitialValues,
      categoryId: values.categoryId,
      unit: values.unit,
      customUnit: values.customUnit,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
    setTimeout(() => document.getElementById("name")?.focus(), 150);
  };

  return (
    <div>
      <div className="mb-8 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold">Add Product</h1>
          <p className="mt-2 text-gray-600">
            Add a new product to your inventory. The form clears after each product so you can keep adding.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {addedCount > 0 && (
            <span className="rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-800">
              {addedCount} added
            </span>
          )}
          <button
            type="button"
            onClick={() => navigate("/inventory/products")}
            className="rounded-lg border bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
          >
            {addedCount > 0 ? "Done: view products" : "View products"}
          </button>
        </div>
      </div>

      <ProductForm
        initialValues={formValues}
        categories={categories}
        loading={creatingProduct}
        onSubmit={handleSubmit}
        submitText="Create Product"
      />
    </div>
  );
}

export default AddProduct;