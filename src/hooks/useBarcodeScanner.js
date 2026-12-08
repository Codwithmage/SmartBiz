import { useEffect, useRef } from "react";

// A scanner "types" the whole barcode very fast and then presses Enter.
// A person types much slower, so a quick burst of keys + Enter is treated as a scan.
const MAX_GAP_MS = 80; // longest pause allowed between two keys of the same scan
const MIN_LENGTH = 4;  // shortest barcode accepted

const isTypingField = (el) =>
  el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");

// Put a box back to what it contained before the scan typed into it
function restoreField(el, value) {
  if (!el || el.value === value) return;
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (!setter) return;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Short beep: high for a good scan, low for a problem */
export function playBeep(ok = true) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = ok ? 1000 : 300;
    gain.gain.value = 0.1;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (ok ? 0.08 : 0.25));
    osc.onended = () => ctx.close();
  } catch (err) {
    /* sound is optional */
  }
}

/**
 * Listens for a barcode scanner anywhere on the page.
 * onScan(code) is called with the scanned number.
 * Works with USB and Bluetooth scanners (they act like a keyboard).
 */
export function useBarcodeScanner(onScan, enabled = true) {
  const onScanRef = useRef(onScan);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) return;

    let buffer = "";
    let lastTime = 0;
    let startField = null;
    let startValue = "";

    const reset = () => {
      buffer = "";
      startField = null;
      startValue = "";
    };

    const handleKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const now = Date.now();
      const gap = now - lastTime;
      lastTime = now;

      if (e.key === "Enter") {
        if (buffer.length >= MIN_LENGTH) {
          // It was a scan: stop Enter from submitting any form
          e.preventDefault();
          e.stopPropagation();
          restoreField(startField, startValue); // remove the digits from the box
          const code = buffer;
          reset();
          onScanRef.current(code);
        } else {
          reset();
        }
        return;
      }

      if (e.key.length !== 1) return; // ignore Shift, arrows, etc.

      // A new burst starts when the buffer is empty or the pause was too long
      if (buffer === "" || gap > MAX_GAP_MS) {
        buffer = "";
        const el = document.activeElement;
        startField = isTypingField(el) ? el : null;
        startValue = startField ? startField.value : "";
      }

      buffer += e.key;
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [enabled]);
}
