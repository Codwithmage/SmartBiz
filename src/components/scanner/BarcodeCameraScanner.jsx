import { useEffect, useRef, useState } from "react";

// Turns technical camera errors into messages a shop worker can understand
function friendlyError(err) {
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera permission was blocked. Allow camera access for this site in your browser settings, then try again.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera was found on this device.";
    case "NotReadableError":
      return "The camera is being used by another app. Close it and try again.";
    default:
      return err?.message || "The camera could not be started.";
  }
}

const NATIVE_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];

/**
 * Opens the phone or laptop camera and reads barcodes.
 *  onScan(code)  - called with each scanned barcode
 *  onClose()     - called when the person closes the camera (or after one scan when keepOpen is false)
 *  keepOpen      - true: stay open to scan many items (sales). false: close after one scan.
 *
 * It uses the phone's built-in barcode reader when the browser has one (fast),
 * and a scanning library when it does not (laptops).
 */
function BarcodeCameraScanner({ onScan, onClose, keepOpen = false, title = "Scan a barcode" }) {
  const videoRef = useRef(null);
  const onScanRef = useRef(onScan);
  const onCloseRef = useRef(onClose);
  const keepOpenRef = useRef(keepOpen);

  const [status, setStatus] = useState("starting"); // starting | scanning | error
  const [errorText, setErrorText] = useState("");
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    onScanRef.current = onScan;
    onCloseRef.current = onClose;
    keepOpenRef.current = keepOpen;
  }, [onScan, onClose, keepOpen]);

  // If nothing is read for a while, show helpful tips
  useEffect(() => {
    if (status !== "scanning") return;
    const timer = setTimeout(() => setSlow(true), 12000);
    return () => clearTimeout(timer);
  }, [status]);

  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    let lastCode = "";
    let lastTime = 0;

    const handleCode = (code) => {
      if (!code) return;
      const now = Date.now();

      // Ignore the same barcode seen again within 2 seconds
      if (code === lastCode && now - lastTime < 2000) return;
      lastCode = code;
      lastTime = now;
      setSlow(false);

      onScanRef.current(code);
      if (!keepOpenRef.current) onCloseRef.current();
    };

    // Fast path: the browser's own barcode reader (most Android phones)
    async function startNative() {
      if (!("BarcodeDetector" in window)) return false;

      try {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        const formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
        if (formats.length === 0) return false;

        const detector = new window.BarcodeDetector({ formats });
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            advanced: [{ focusMode: "continuous" }],
          },
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return true;
        }

        const video = videoRef.current;
        video.srcObject = stream;
        await video.play();

        let timer = null;
        const tick = async () => {
          if (cancelled) return;
          try {
            if (video.readyState >= 2) {
              const found = await detector.detect(video);
              if (found.length > 0) handleCode(found[0].rawValue);
            }
          } catch (err) {
            /* a frame could not be read: try the next one */
          }
          timer = setTimeout(tick, 120);
        };
        tick();

        stop = () => {
          if (timer) clearTimeout(timer);
          stream.getTracks().forEach((t) => t.stop());
        };
        setStatus("scanning");
        return true;
      } catch (err) {
        if (err?.name === "NotAllowedError" || err?.name === "NotFoundError") throw err;
        return false; // anything else: use the library instead
      }
    }

    // Slower path: a scanning library (laptops and other browsers)
    async function startLibrary() {
      const [{ BrowserMultiFormatReader }, { DecodeHintType, BarcodeFormat }] = await Promise.all([
        import("@zxing/browser"),
        import("@zxing/library"),
      ]);
      if (cancelled) return;

      const hints = new Map();
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.EAN_13,
        BarcodeFormat.EAN_8,
        BarcodeFormat.UPC_A,
        BarcodeFormat.UPC_E,
        BarcodeFormat.CODE_128,
        BarcodeFormat.QR_CODE,
      ]);

      const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 80 });

      const controls = await reader.decodeFromConstraints(
        {
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
            advanced: [{ focusMode: "continuous" }],
          },
        },
        videoRef.current,
        (result) => {
          if (result) handleCode(result.getText());
        }
      );

      if (cancelled) {
        controls.stop();
        return;
      }
      stop = () => controls.stop();
      setStatus("scanning");
    }

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus("error");
        setErrorText(
          "This browser cannot open the camera. Use Chrome, and make sure the site address starts with https."
        );
        return;
      }

      try {
        const usedNative = await startNative();
        if (!usedNative && !cancelled) await startLibrary();
      } catch (err) {
        if (!cancelled) {
          console.error("Camera scanner error:", err);
          setStatus("error");
          setErrorText(friendlyError(err));
        }
      }
    }

    start();

    return () => {
      cancelled = true;
      stop(); // turns the camera off
    };
  }, []);

  return (
    <div className="no-print fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-4 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-bold text-gray-900">{title}</h3>
          <button
            type="button"
            onClick={() => onCloseRef.current()}
            className="rounded-md bg-gray-100 px-3 py-1 text-sm font-semibold text-gray-700 hover:bg-gray-200"
          >
            Close
          </button>
        </div>

        {status !== "error" && (
          <div className="relative overflow-hidden rounded-lg bg-black">
            <video ref={videoRef} muted playsInline className="h-64 w-full object-cover" />
            <div className="pointer-events-none absolute inset-x-6 top-1/2 h-0.5 -translate-y-1/2 bg-red-500/80" />
          </div>
        )}

        {status === "starting" && (
          <p className="mt-3 text-center text-sm text-gray-600">Starting camera...</p>
        )}
        {status === "scanning" && !slow && (
          <p className="mt-3 text-center text-sm text-gray-600">
            Hold the barcode flat and steady inside the frame, about 15 to 25 cm away, in good light.
            {keepOpenRef.current ? " Scan the next item when you are ready." : ""}
          </p>
        )}
        {status === "scanning" && slow && (
          <div className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
            <p className="font-semibold">Having trouble reading it?</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              <li>Move the barcode a little closer or further until it looks sharp.</li>
              <li>Keep the barcode flat. Curved cans and bottles are hard for a camera.</li>
              <li>Add more light and avoid shine or glare on the barcode.</li>
              <li>You can also type the barcode number instead, or use a barcode scanner.</li>
            </ul>
          </div>
        )}
        {status === "error" && (
          <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{errorText}</p>
        )}
      </div>
    </div>
  );
}

export default BarcodeCameraScanner;
