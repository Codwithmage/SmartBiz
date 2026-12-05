// Small helpers for remembering things on the device (login, profile, business)
// so the app still knows who you are when there is no internet.

const PREFIX = "smartbiz:";

export function saveCache(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch (err) {
    /* storage full or blocked - ignore */
  }
}

export function readCache(key) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return null;
  }
}

export function clearAllCache() {
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(PREFIX))
      .forEach((k) => localStorage.removeItem(k));
  } catch (err) {
    /* ignore */
  }
}

// True when a failed request was caused by the connection (not by bad data).
// "navigator.onLine" can say true even when there is no real internet, so we also read the error.
export function isNetworkError(err) {
  if (!err) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const text = String(err.message || err.details || err).toLowerCase();
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|network error|timed? ?out|err_internet|err_network/.test(
    text
  );
}
