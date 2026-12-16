import { useEffect, useRef, useState } from "react";
import { liveQuery } from "dexie";
import { offlineDb } from "../../db/offlineDb";

const MAX_ATTEMPTS = 10; // same limit used by the upload code
const TABLES = ["sales", "products", "services", "expenses"];
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function describeRow(table, row) {
  if (table === "sales") {
    const when = row.created_at ? new Date(row.created_at).toLocaleString() : "";
    return `Sale made on ${when}`;
  }
  if (table === "expenses") return row.title || "Expense";
  return row.name || "Item";
}

// Reads what is waiting to upload from the phone's own storage (uses no data)
async function readWaiting() {
  let sales = 0;
  let others = 0;
  const problems = [];

  for (const table of TABLES) {
    const rows = await offlineDb[table].where("synced").equals(0).toArray();

    rows.forEach((row) => {
      // A product, service or expense with an error needs attention straight away.
      // A sale is retried several times first.
      const hasProblem =
        (table !== "sales" && !!row.sync_error) || (row.attempts || 0) >= MAX_ATTEMPTS;

      if (hasProblem) {
        problems.push({
          table,
          id: row.id,
          name: describeRow(table, row),
          error: row.sync_error || "The upload failed.",
        });
      } else if (table === "sales") {
        sales += 1;
      } else {
        others += 1;
      }
    });
  }

  // Categories have no "synced" index, so they are read differently
  const categoryRows = (await offlineDb.categories.toArray()).filter((row) => row.synced === 0);
  categoryRows.forEach((row) => {
    const hasProblem = !!row.sync_error || (row.attempts || 0) >= MAX_ATTEMPTS;
    if (hasProblem) {
      problems.push({
        table: "categories",
        id: row.id,
        name: describeRow("categories", row),
        error: row.sync_error || "The upload failed.",
      });
    } else {
      others += 1;
    }
  });

  return { sales, others, problems };
}

function friendlyError(problem) {
  const text = problem.error || "";
  const kind =
    problem.table === "services" ? "service" : problem.table === "categories" ? "category" : "product";

  if (/idx_products_business_name|duplicate key/i.test(text)) {
    return `A ${kind} named "${problem.name}" already exists (it may have been removed earlier).`;
  }
  return text;
}

function OfflineBanner() {
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [data, setData] = useState({ sales: 0, others: 0, problems: [] });
  const [uploading, setUploading] = useState(false);
  const [justUploaded, setJustUploaded] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [renaming, setRenaming] = useState({}); // { [id]: "new name" }
  const [notice, setNotice] = useState("");
  const previousWaiting = useRef(0);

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

  // Live count of items waiting to upload
  useEffect(() => {
    const subscription = liveQuery(readWaiting).subscribe({
      next: setData,
      error: (err) => console.error("Offline banner error:", err),
    });
    return () => subscription.unsubscribe();
  }, []);

  const { sales, others, problems } = data;
  const waiting = sales + others;

  // When everything has been uploaded, show a short "done" message
  useEffect(() => {
    setUploading(false);
    if (previousWaiting.current > 0 && waiting === 0 && problems.length === 0) {
      setJustUploaded(true);
      const timer = setTimeout(() => setJustUploaded(false), 4000);
      previousWaiting.current = waiting;
      return () => clearTimeout(timer);
    }
    previousWaiting.current = waiting;
  }, [waiting, problems.length]);

  // Stop showing "Uploading..." if nothing changes for a while
  useEffect(() => {
    if (!uploading) return;
    const timer = setTimeout(() => setUploading(false), 20000);
    return () => clearTimeout(timer);
  }, [uploading]);

  // Close the review panel when there is nothing left to review
  useEffect(() => {
    if (problems.length === 0) setReviewOpen(false);
  }, [problems.length]);

  const handleUploadNow = () => {
    setUploading(true);
    window.dispatchEvent(new Event("smartbiz:sync-now"));
  };

  // Give a product/service a new name and try again
  const renameAndRetry = async (problem) => {
    const name = (renaming[problem.id] || "").trim();
    if (!name) return;

    const row = await offlineDb[problem.table].get(problem.id);
    if (!row) return;

    const update = { name, attempts: 0, sync_error: null, sending: false };
    if (problem.table === "products" && row._payload) {
      update._payload = { ...row._payload, name };
    }

    await offlineDb[problem.table].update(problem.id, update);
    setRenaming((prev) => ({ ...prev, [problem.id]: "" }));
    setNotice("");
    window.dispatchEvent(new Event("smartbiz:sync-now"));
  };

  // Remove an item from this device so it is never uploaded
  const discard = async (problem) => {
    if (problem.table === "products") {
      const waitingSales = await offlineDb.sales.where("synced").equals(0).toArray();
      const usedInSale = waitingSales.some((sale) =>
        (sale.items || []).some((item) => item.product_id === problem.id)
      );
      if (usedInSale) {
        setNotice(
          `"${problem.name}" cannot be discarded because a sale made offline includes it. Rename it instead.`
        );
        return;
      }
    }

    if (
      !window.confirm(
        `Discard "${problem.name}"? It will be deleted from this device and will not be uploaded.`
      )
    ) {
      return;
    }

    await offlineDb[problem.table].delete(problem.id);
    setNotice("");
  };

  const parts = [];
  if (sales > 0) parts.push(plural(sales, "sale", "sales"));
  if (others > 0) parts.push(plural(others, "other item", "other items"));
  const waitingText = parts.join(" and ");

  let message = null;
  let style = "";
  let showButton = false;

  if (problems.length > 0) {
    message = `${plural(problems.length, "item", "items")} could not be uploaded and need${
      problems.length === 1 ? "s" : ""
    } your attention.`;
    style = "bg-red-100 text-red-900 border-red-300";
  } else if (!isOnline) {
    message =
      waiting > 0
        ? `You are offline. ${waitingText} saved on this device and will upload when the internet returns.`
        : "You are offline. You can keep selling. Everything is saved on this device.";
    style = "bg-amber-100 text-amber-900 border-amber-300";
  } else if (waiting > 0) {
    message = uploading
      ? `Uploading ${waitingText}...`
      : `${waitingText} waiting to upload. It will upload automatically.`;
    style = "bg-blue-100 text-blue-900 border-blue-300";
    showButton = !uploading;
  } else if (justUploaded) {
    message = "All offline work has been uploaded ✓";
    style = "bg-green-100 text-green-900 border-green-300";
  }

  if (!message) return null;

  return (
    <div className="no-print">
      <div className={`flex items-center justify-between gap-3 border-b px-4 py-2 text-sm font-medium ${style}`}>
        <span>{message}</span>

        {showButton && (
          <button
            type="button"
            onClick={handleUploadNow}
            className="shrink-0 rounded bg-white/80 px-3 py-1 text-xs font-semibold hover:bg-white"
          >
            Upload now
          </button>
        )}

        {problems.length > 0 && (
          <button
            type="button"
            onClick={() => setReviewOpen((open) => !open)}
            className="shrink-0 rounded bg-white/80 px-3 py-1 text-xs font-semibold hover:bg-white"
          >
            {reviewOpen ? "Hide" : "Review"}
          </button>
        )}
      </div>

      {problems.length > 0 && reviewOpen && (
        <div className="space-y-3 border-b border-red-300 bg-white px-4 py-3">
          {notice && <p className="rounded bg-amber-100 p-2 text-xs text-amber-900">{notice}</p>}

          {problems.map((problem) => {
            const canFix =
              problem.table === "products" ||
              problem.table === "services" ||
              problem.table === "categories";
            const canDiscard = problem.table !== "sales";

            return (
              <div key={`${problem.table}-${problem.id}`} className="rounded-lg border p-3 text-sm">
                <p className="font-semibold text-gray-900">
                  {problem.name}{" "}
                  <span className="text-xs font-normal text-gray-500">({problem.table})</span>
                </p>
                <p className="mt-1 text-xs text-red-700">{friendlyError(problem)}</p>

                {canFix && (
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      value={renaming[problem.id] || ""}
                      onChange={(e) =>
                        setRenaming((prev) => ({ ...prev, [problem.id]: e.target.value }))
                      }
                      placeholder="Type a different name"
                      className="w-full rounded border p-2 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => renameAndRetry(problem)}
                      disabled={!(renaming[problem.id] || "").trim()}
                      className="shrink-0 rounded bg-blue-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"
                    >
                      Rename and retry
                    </button>
                  </div>
                )}

                {canDiscard && (
                  <div className="mt-2 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => discard(problem)}
                      className="text-xs font-semibold text-red-600 hover:underline"
                    >
                      Discard
                    </button>
                    {canFix && (
                      <span className="text-xs text-gray-500">
                        If it is already in your list, tap Discard.
                      </span>
                    )}
                  </div>
                )}

                {problem.table === "sales" && (
                  <p className="mt-2 text-xs text-gray-500">
                    Sales are never deleted automatically. Please contact support with this message.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default OfflineBanner;
