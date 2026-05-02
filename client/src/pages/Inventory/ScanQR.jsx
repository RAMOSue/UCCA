// src/pages/Inventory/ScanQR.jsx
import { useEffect, useRef, useState, useContext, useCallback } from "react";
import { Html5Qrcode } from "html5-qrcode";
import axios from "axios";
import { BorrowingContext } from "../../../context/borrowingContext";
import { UserContext } from "../../../context/userContext";
import { SidebarContext } from "../../../context/SidebarContext";
import { useNavigate, useLocation } from "react-router-dom";
import toast from "react-hot-toast";
import { Camera, RotateCw, RefreshCw, AlertCircle, Trash2 } from "lucide-react";
import AddToCartModal from "../../components/modals/AddToCartModal";
import BorrowPhotoCaptureModal from "../../components/modals/BorrowPhotoCaptureModal";

const GLOBAL_SCAN_COOLDOWN_MS = 750;
const PER_CODE_COOLDOWN_MS = 3000;

export default function ScanQR() {
  const [lastScannedItem, setLastScannedItem] = useState(null);
  const [error, setError] = useState("");
  const [isStarting, setIsStarting] = useState(false);
  const [cameraDevices, setCameraDevices] = useState([]);
  const [activeCameraId, setActiveCameraId] = useState(null);
  const [isFlipped, setIsFlipped] = useState(false);
  const [isFrontCamera, setIsFrontCamera] = useState(false);
  const [isScannerActive, setIsScannerActive] = useState(true);
  const [showAddToCartModal, setShowAddToCartModal] = useState(false);
  const [addedItemName, setAddedItemName] = useState("");
  const [scanHistory, setScanHistory] = useState([]);
  const [scanFlash, setScanFlash] = useState(false); // ✅ STEP 6.2: Scan flash effect

  const html5QrcodeRef = useRef(null);
  const scannerRunningRef = useRef(false);
  const isUnmountedRef = useRef(false);
  const scannedCodesRef = useRef(new Map());
  const lastGlobalScanRef = useRef(0);
  const cartRef = useRef([]);
  const userRef = useRef(null);
  const videoTrackRef = useRef(null);
  const overlayRef = useRef(null);
  const scrollRef = useRef(null); // ✅ STEP 6.3: Auto-scroll receipt
  const startScannerRef = useRef(null); // ✅ FIXED: Track current scanner attempt to prevent re-entrancy

  const [aiAssistEnabled, setAiAssistEnabled] = useState(true);
  const analyzeIntervalRef = useRef(null);
  const [submitting, setSubmitting] = useState(false);
  const [photoCaptureOpen, setPhotoCaptureOpen] = useState(false);
  const [currentRequestId, setCurrentRequestId] = useState(null);

  const { cart, addToCart, removeFromCart, requestId, setRequestId, submitBorrowRequest, refreshAvailableItemsFromServer } = useContext(BorrowingContext);
  const { user } = useContext(UserContext);
  const { setSidebarOpen } = useContext(SidebarContext);
  const navigate = useNavigate();
  const location = useLocation();

  // ✅ Cashier beep sound function
  const playBeepSound = useCallback(() => {
    try {
      const audioContext = new (window.AudioContext || window.webkitAudioContext)();
      const oscillator = audioContext.createOscillator();
      const gainNode = audioContext.createGain();
      
      oscillator.connect(gainNode);
      gainNode.connect(audioContext.destination);
      
      // Beep parameters: high pitch, short duration
      oscillator.frequency.value = 800; // 800 Hz
      oscillator.type = 'sine';
      
      gainNode.gain.setValueAtTime(0.3, audioContext.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.1);
      
      oscillator.start(audioContext.currentTime);
      oscillator.stop(audioContext.currentTime + 0.1);
    } catch (err) {
      console.warn('Beep sound not supported:', err.message);
    }
  }, []);

  useEffect(() => {
    cartRef.current = cart;
  }, [cart]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  // ✅ Initialize borrowing session
  useEffect(() => {
    const initBorrowingSession = async () => {
      if (!requestId) {
        try {
          const res = await axios.post("/api/borrow/start");
          setRequestId(res.data.borrowingId || res.data.request_id || null);
          console.log("✅ Borrowing session started:", res.data.borrowingId || res.data.request_id);
        } catch (err) {
          console.error("❌ Borrowing session error:", err.response?.data || err.message);
          toast.error("❌ Cannot start borrowing session.");
        }
      }
    };
    initBorrowingSession();
  }, [requestId, setRequestId]);

  const computeQrbox = useCallback(() => {
    const el = document.getElementById("qr-root");
    if (!el) return 250;
    // Calculate qrbox based on container - use smaller of width/height
    // For a 2/3 width container (left panel), with 16:9 aspect ratio
    const width = el.offsetWidth || 500;
    const height = el.offsetHeight || 500;
    const size = Math.min(width, height) * 0.6; // Use 60% of smallest dimension
    return Math.max(180, Math.min(size, 350));
  }, []);

  const normalizeScanPayload = (raw) => {
    const type =
      raw?.type ||
      (raw?.unit_id || raw?.inventory_unit_id ? "unit" : "item");
    const data = raw?.data || raw || {};
    const unitId = data.unit_id || data.inventory_unit_id || data.id || null;
    const itemId = data.item_id || data.id || unitId;
    const itemName =
      type === "unit" ? data.item_name || data.name : data.name || data.item_name;
    return {
      type,
      data: {
        unit_id: unitId,
        item_id: itemId,
        name: itemName,
        category: data.category ?? null,
        size: data.size ?? null,
        status: data.status ?? null,
        garment_type: data.garment_type ?? null,
        qr_code_text: data.qr_code_text ?? null,
        qr_code_url: data.qr_code_url ?? null,
      },
    };
  };

  // Capture a processed frame from the video element applying the same
  // brightness/contrast adjustments we made (so the server gets the enhanced image).
  const captureProcessedFrameAsBlob = useCallback(async (videoEl) => {
    const canvas = document.createElement("canvas");
    canvas.width = videoEl.videoWidth || 640;
    canvas.height = videoEl.videoHeight || 480;
    const ctx = canvas.getContext("2d");

    // Apply current CSS filter (if supported) so the server receives the enhanced frame
    const styleFilter = window.getComputedStyle(videoEl).filter || "";
    try {
      ctx.filter = styleFilter;
    } catch (e) {
      // ignore unsupported filter strings
    }

    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);

    return await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.85)
    );
  }, []);

  // Compute luminance multiplier for auto-brightness adjustments
  const computeLuminanceMultiplier = useCallback((videoEl, sampleSize = 200) => {
    try {
      const canvas = document.createElement("canvas");
      const w = Math.min(videoEl.videoWidth || 640, sampleSize);
      const h = Math.min(videoEl.videoHeight || 480, Math.round(sampleSize * (videoEl.videoHeight / (videoEl.videoWidth || 1))));
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(videoEl, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      let sum = 0;
      let count = 0;
      for (let i = 0; i < data.length; i += 16) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        sum += lum;
        count++;
      }
      const avg = sum / Math.max(1, count);
      const target = 120;
      let mult = target / (avg + 1e-6);
      mult = Math.max(0.6, Math.min(1.6, mult));
      return mult;
    } catch (e) {
      return 1;
    }
  }, []);

  // Attempt to enable continuous focus/exposure/zoom if supported by the camera
  const tryEnableCameraAssists = useCallback(async () => {
    try {
      const track = videoTrackRef.current;
      if (!track) return;
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      const advanced = [];
      if (caps.focusMode && caps.focusMode.includes("continuous")) {
        advanced.push({ focusMode: "continuous" });
      }
      if (caps.exposureMode && caps.exposureMode.includes("continuous")) {
        advanced.push({ exposureMode: "continuous" });
      }
      if (caps.zoom) {
        const min = caps.zoom.min || 1;
        const max = caps.zoom.max || 1;
        const targetZoom = Math.min(max, Math.max(min, (min + max) / 2));
        advanced.push({ zoom: targetZoom });
      }
      if (advanced.length) {
        try {
          await track.applyConstraints({ advanced });
        } catch (e) {
          console.warn("Camera assist constraints failed:", e.message);
        }
      }
    } catch (e) {
      console.warn("tryEnableCameraAssists error:", e.message);
    }
  }, []);

  // Start/stop analysis loop for auto brightness and camera assists
  const startAnalysisLoop = useCallback(() => {
    if (analyzeIntervalRef.current) return;
    analyzeIntervalRef.current = setInterval(() => {
      try {
        const videoEl = document.querySelector("#qr-root video");
        if (!videoEl) return;
        if (!aiAssistEnabled) return;
        const mult = computeLuminanceMultiplier(videoEl);
        videoEl.style.transition = "filter 250ms linear";
        videoEl.style.filter = `brightness(${mult}) contrast(1.05)`;
        tryEnableCameraAssists();
      } catch (e) {
        console.warn("analysis loop error:", e.message);
      }
    }, 900);
  }, [aiAssistEnabled, computeLuminanceMultiplier, tryEnableCameraAssists]);

  const stopAnalysisLoop = useCallback(() => {
    if (analyzeIntervalRef.current) {
      clearInterval(analyzeIntervalRef.current);
      analyzeIntervalRef.current = null;
    }
  }, []);

  // ✅ AI fallback function
  const handleImageScanFallback = useCallback(async () => {
    try {
      const videoEl = document.querySelector("#qr-root video");
      if (!videoEl) return;
      // Capture a processed frame (applies CSS filter via canvas) so the model receives
      // the brightness/contrast-enhanced image.
      const blob = await captureProcessedFrameAsBlob(videoEl);
      const formData = new FormData();
      formData.append("image", blob, "frame.jpg");

      const res = await axios.post("/api/inventory/scan/image", formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });

      const normalized = normalizeScanPayload(res.data);
      const { data } = normalized;
      const uniqueUnitId = data.unit_id || data.item_id;

      if (!cartRef.current.some((c) => c.unitId === uniqueUnitId)) {
        if (!requestId) {
          toast.error("Please wait, setting up borrowing session...");
          return;
        }
        await addToCart({
          unitId: data.unit_id,
          itemId: data.item_id,
          name: data.name,
          size: data.size,
          image_url: data.qr_code_url,
          category: data.category,
          garment_type: data.garment_type,
        });
        
        // Show success modal
        setAddedItemName(data.name);
        setShowAddToCartModal(true);
        
        // Auto-close modal after 2 seconds
        setTimeout(() => {
          setShowAddToCartModal(false);
        }, 2000);
      }

      setLastScannedItem({
        type: data.type || "item",
        name: data.name,
        category: data.category || "—",
        size: data.size || "N/A",
        status: data.status || "Unknown",
      });
      setError("");
    } catch (err) {
      console.error("AI scan fallback failed:", err);
      toast.error("❌ Unable to detect QR via AI model.");
    }
  }, [addToCart, requestId]);

  const stopScanner = useCallback(async () => {
    console.log("🛑 Stopping scanner...");
    const inst = html5QrcodeRef.current;
    
    // ✅ AGGRESSIVE CLEANUP: Ensure complete state machine reset
    if (inst) {
      try {
        console.log("⏹️ Calling inst.stop()...");
        await inst.stop();
        console.log("✅ inst.stop() completed");
      } catch (e) {
        console.warn("⚠️ inst.stop() warning:", e.message);
      }
      
      // Wait after stop
      await new Promise(resolve => setTimeout(resolve, 500));
      
      try {
        console.log("🧹 Calling inst.clear()...");
        await inst.clear();
        console.log("✅ inst.clear() completed");
      } catch (e) {
        console.warn("⚠️ inst.clear() warning:", e.message);
      }
    }
    
    // ✅ CRITICAL: Set refs to null BEFORE clearing DOM to avoid state conflicts
    scannerRunningRef.current = false;
    html5QrcodeRef.current = null;

    // Stop video tracks directly (backup safety mechanism)
    if (videoTrackRef.current) {
      try {
        console.log("🎬 Stopping video track...");
        videoTrackRef.current.stop();
        console.log("✅ Video track stopped");
      } catch (e) {
        console.warn("⚠️ Video track stop warning:", e.message);
      }
      videoTrackRef.current = null;
    }
    
    // ✅ Clear qr-root contents to reset html5-qrcode state (keep element in DOM)
    // The element is part of JSX so it will always be available
    console.log("🧹 Clearing qr-root contents...");
    const container = document.getElementById("qr-root");
    if (container) {
      container.innerHTML = "";
      // Remove all children to ensure clean slate
      while (container.firstChild) {
        container.removeChild(container.firstChild);
      }
      console.log("✅ qr-root cleared");
    }
    
    // ✅ CRITICAL: Extended wait to ensure browser fully releases camera
    // This prevents "already under transition" errors from lingering state
    console.log("⏳ Waiting 1500ms for browser to fully release camera resource...");
    await new Promise(resolve => setTimeout(resolve, 1500));
    console.log("✅ Camera resource released");
  }, []);

  const onScanSuccess = useCallback(
    async (decodedText) => {
      const now = Date.now();
      if (now - lastGlobalScanRef.current < GLOBAL_SCAN_COOLDOWN_MS) return;
      lastGlobalScanRef.current = now;

      const cleanQR = decodeURIComponent(decodedText).trim();
      const prevTime = scannedCodesRef.current.get(cleanQR);
      if (prevTime && now - prevTime < PER_CODE_COOLDOWN_MS) return;
      scannedCodesRef.current.set(cleanQR, now);

      try {
        let res;
        try {
          res = await axios.get(
            `/api/inventory/scan/text/${encodeURIComponent(cleanQR)}`
          );
        } catch (e) {
          if (e?.response?.status === 404) {
            try {
              res = await axios.get(
                `/api/inventory/scan/flexible/${encodeURIComponent(cleanQR)}`
              );
            } catch (err) {
              // If both fail, trigger AI fallback
              await handleImageScanFallback();
              return;
            }
          } else throw e;
        }

        const normalized = normalizeScanPayload(res.data);
        const { type, data } = normalized;
        const uniqueUnitId = data.unit_id || data.item_id;

        if (!cartRef.current.some((c) => c.unitId === uniqueUnitId)) {
          if (!requestId) {
            toast.error("Please wait, setting up borrowing session...");
            return;
          }
          if (data.status && data.status.toLowerCase() !== "available") {
            toast.error(`❌ "${data.name}" is not available.`);
            return;
          }
          await addToCart({
            unitId: data.unit_id,
            itemId: data.item_id,
            name: data.name,
            size: data.size,
            image_url: data.qr_code_url,
            category: data.category,
            garment_type: data.garment_type,
          });
          
          // Show success modal
          setAddedItemName(data.name);
          setShowAddToCartModal(true);
          
          // Auto-close modal after 2 seconds
          setTimeout(() => {
            setShowAddToCartModal(false);
          }, 2000);
        }

        setLastScannedItem({
          type,
          name: data.name,
          category: data.category || "—",
          size: data.size || "N/A",
          status: data.status || "Unknown",
        });
        // ✅ STEP 6.2: Add scan flash effect
        setScanFlash(true);
        setTimeout(() => setScanFlash(false), 300);
        // ✅ STEP 6.1: Play cashier beep sound
        playBeepSound();
        // ✅ STEP 6.3: Auto-scroll receipt to bottom
        setTimeout(() => {
          if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          }
        }, 0);
        // ✅ NEW: Add to scan history
        setScanHistory(prev => [data.name, ...prev.slice(0, 4)]);
        setError("");
      } catch (err) {
        console.error("Scan error:", err?.response?.data || err.message);
        setError("❌ Item not found or server error.");
        setLastScannedItem(null);
        // Optional: trigger fallback here as well
        // await handleImageScanFallback();
      }
    },
    [addToCart, requestId, handleImageScanFallback, playBeepSound]
  );

  const startScanner = useCallback(
    async (cameraId, retryCount = 0) => {
      // ✅ FIXED: Prevent concurrent start operations by tracking attempts
      if (isUnmountedRef.current) {
        console.warn("⚠️ Component unmounted, skipping start");
        return;
      }

      // ✅ FIXED: Guard against concurrent calls
      const attemptId = Date.now();
      startScannerRef.current = attemptId;
      const maxRetries = 3; // Maximum retry attempts for state machine errors
      
      console.log(
        `🚀 startScanner attempt #${attemptId} (retry: ${retryCount}/${maxRetries}) with cameraId:`,
        cameraId
      );

      if (scannerRunningRef.current) {
        console.warn("⚠️ Scanner already running, stopping first...");
        await stopScanner();
        // Extra wait after stopScanner completes
        await new Promise(resolve => setTimeout(resolve, 1000));
      }

      // ✅ CRITICAL: Wait longer to allow old state machine to fully reset
      const waitAfterStop = 2000 + retryCount * 1000; // Increase wait with each retry
      console.log(`⏳ Waiting ${waitAfterStop}ms for html5-qrcode state machine to fully reset...`);
      await new Promise(resolve => setTimeout(resolve, waitAfterStop));

      // ✅ Check if another call came in while waiting
      if (startScannerRef.current !== attemptId) {
        console.warn("⚠️ Another startScanner call came in, abandoning attempt #", attemptId);
        return;
      }

      setIsStarting(true);
      setError("");

      const config = {
        fps: 15,
        qrbox: computeQrbox(),
        aspectRatio: 16 / 9,
        disableFlip: false,
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
      };

      try {
        // ✅ CRITICAL: Give React time to mount and attach the qr-root element to the DOM
        // This prevents race conditions where the async effect runs before render is complete
        console.log("⏳ Allowing React to fully mount component...");
        await new Promise(resolve => setTimeout(resolve, 100));

        // ✅ CRITICAL FIX: Wait for qr-root element to be in DOM before creating instance
        // The element is part of JSX but might not be attached to DOM immediately
        let container = null;
        let retries = 0;
        const maxRetries = 50; // 5 seconds max (50 * 100ms)
        
        while (!container && retries < maxRetries) {
          container = document.getElementById("qr-root");
          if (!container) {
            console.log(`⏳ qr-root not yet in DOM (attempt ${retries + 1}/${maxRetries}), waiting...`);
            await new Promise(resolve => setTimeout(resolve, 100));
            retries++;
          }
        }

        if (!container) {
          console.error("❌ qr-root element not found after maximum retries");
          console.log("📋 DOM structure:", document.body.innerHTML.substring(0, 800));
          throw new Error("qr-root element still not available after 5 seconds. Component may not be fully rendered. Try refreshing the page.");
        }
        
        console.log(`✅ qr-root element found after ${retries} retries`);
        // Clear any inner content to ensure clean state for html5-qrcode
        container.innerHTML = "";
        while (container.firstChild) {
          container.removeChild(container.firstChild);
        }
        
        // ✅ CRITICAL: Extended wait to allow library's internal state to fully reset
        // The html5-qrcode library maintains internal state that can persist
        // even after clearing the DOM. We need to give it time to fully reset.
        const waitAfterDomClear = 2000 + retryCount * 1000;
        console.log(`⏳ Waiting ${waitAfterDomClear}ms for html5-qrcode state to fully reset...`);
        await new Promise(resolve => setTimeout(resolve, waitAfterDomClear));

        // ✅ Check if another call came in during wait
        if (startScannerRef.current !== attemptId) {
          console.warn("⚠️ Another startScanner call came in during reset wait, abandoning attempt #", attemptId);
          return;
        }

        // Create fresh Html5Qrcode instance with the clean container
        const inst = new Html5Qrcode("qr-root", { verbose: false });
        html5QrcodeRef.current = inst;
        console.log("✅ Html5Qrcode instance created");

        // ✅ CRITICAL: Another wait to ensure instance is fully initialized
        const waitBeforeStart = 500 + retryCount * 500;
        console.log(`⏳ Waiting ${waitBeforeStart}ms before calling inst.start()...`);
        await new Promise(resolve => setTimeout(resolve, waitBeforeStart));

        // ✅ Check if another call came in while preparing
        if (startScannerRef.current !== attemptId) {
          console.warn("⚠️ Another startScanner call came in, abandoning attempt #", attemptId);
          try {
            await inst.stop();
          } catch (e) {
            console.warn("⚠️ Could not stop instance:", e.message);
          }
          return;
        }

        // ✅ Final check: ensure we're still the current attempt right before starting
        if (startScannerRef.current !== attemptId) {
          console.warn("⚠️ Another startScanner call came in during final setup attempt #", attemptId);
          try {
            await inst.stop();
          } catch (e) {
            console.warn("⚠️ Could not stop instance:", e.message);
          }
          return;
        }
        
        // ✅ CRITICAL: html5-qrcode expects cameraId as STRING or minimal object
        // Only 'facingMode' and 'deviceId' are supported, NO width/height constraints!
        // Pass cameraId directly as string if available, otherwise use basic video
        let cameraConfig;
        if (cameraId) {
          // Pass camera ID as plain string
          cameraConfig = cameraId;
          console.log("🎬 Calling inst.start() with cameraId string:", cameraConfig);
        } else {
          // Just use basic video - let browser choose
          cameraConfig = { video: true };
          console.log("🎬 Calling inst.start() with basic video");
        }
        
        try {
          // ✅ FIXED: Pass cameraId/config as first param, config object as second
          await inst.start(cameraConfig, config, onScanSuccess);
          console.log("✅ Scanner started successfully");
          scannerRunningRef.current = true;
        } catch (constraintErr) {
          const errMsg = constraintErr?.message || String(constraintErr) || "";
          
          // ✅ CRITICAL: "already under transition" is state machine corruption
          // DO NOT attempt fallback on same instance - it will fail again!
          // Go directly to retry mode instead
          if (errMsg.includes("transition") || errMsg.includes("already")) {
            console.error("❌ State machine error detected:", errMsg);
            
            if (retryCount < maxRetries) {
              console.warn(`⚠️ State machine corrupt, retrying (${retryCount + 1}/${maxRetries})...`);
              // Clean up this instance and retry with even longer waits
              try {
                await inst.stop();
              } catch {
                // Ignore
              }
              html5QrcodeRef.current = null;
              
              // Wait significantly longer before retry
              const retryWait = 3000 + retryCount * 2000;
              console.log(`⏳ Waiting ${retryWait}ms before retry...`);
              await new Promise(resolve => setTimeout(resolve, retryWait));
              
              // Check if still wanted
              if (startScannerRef.current !== attemptId) {
                console.warn("⚠️ Another call came in, abandoning retry");
                return;
              }
              
              // Recursive retry with incremented counter
              return await startScanner(cameraId, retryCount + 1);
            } else {
              throw new Error(`Scanner state machine corrupted after ${retryCount + 1} retries: ${errMsg}. Please refresh the page.`);
            }
          }
          
          // ✅ Only try basic video fallback for non-state-machine errors
          // (e.g., constraint errors, device errors, etc.)
          console.warn("⚠️ Constraints failed, trying basic video...", errMsg);
          
          try {
            console.log("🎬 Retrying with basic video...");
            await inst.start({ video: true }, config, onScanSuccess);
            console.log("✅ Scanner started successfully with basic video");
            scannerRunningRef.current = true;
          } catch (basicErr) {
            const errorMsg = basicErr?.message || String(basicErr).substring(0, 100) || "Unknown error";
            console.error("❌ Failed even with basic video:", errorMsg);
            console.error("🔍 Full error object:", basicErr);
            throw new Error(`Camera initialization failed: ${errorMsg}`);
          }
        }

        // ✅ FIXED: Get fresh DOM reference and configure video element
        const freshContainer = document.getElementById("qr-root");
        if (freshContainer) {
          const videoEl = freshContainer.querySelector("video");
          if (videoEl) {
            console.log("📺 Configuring video element...");
            
            // Get video track for later reference
            videoTrackRef.current = videoEl.srcObject?.getVideoTracks?.()[0] || null;
            
            // Style the video element
            videoEl.style.width = "100%";
            videoEl.style.height = "100%";
            videoEl.style.objectFit = "contain";
            videoEl.style.borderRadius = "0.75rem";
            videoEl.style.backgroundColor = "#000";
            
            console.log("✅ Video element configured");
            
            // Start AI assist analysis loop
            startAnalysisLoop();
          } else {
            console.warn("⚠️ Video element not found in qr-root");
          }
        } else {
          console.warn("⚠️ qr-root element not found after scanner started");
        }

      } catch (err) {
        const errorMsg = err?.message || String(err) || "Unknown error";
        console.error("❌ Failed to start scanner:", errorMsg);
        console.error("Error object:", err);
        console.error("Error stack:", err?.stack);
        
        // Provide specific error guidance
        let errorHint = "❌ Unable to access camera. Check permissions or try another camera.";
        
        if (errorMsg.includes("DOM") || errorMsg.includes("qr-root") || errorMsg.includes("not found")) {
          errorHint = "❌ Camera container not found. Try refreshing the page.";
        } else if (errorMsg.includes("transition") || errorMsg.includes("already") || errorMsg.includes("corrupted")) {
          errorHint = "❌ Camera state corrupted. Please refresh the page and try again.";
        } else if (errorMsg.includes("NotAllowedError") || errorMsg.includes("Permission") || errorMsg.includes("permission")) {
          errorHint = "❌ Camera permission denied. Enable camera in browser settings.";
        } else if (errorMsg.includes("NotFoundError")) {
          errorHint = "❌ No camera found. Ensure a camera is connected.";
        } else if (errorMsg.includes("NotReadableError") || errorMsg.includes("already in use")) {
          errorHint = "❌ Camera in use by another app. Close other apps and try again.";
        } else if (errorMsg.includes("InsecureContextError")) {
          errorHint = "❌ Camera requires HTTPS connection.";
        } else if (errorMsg.includes("OverconstrainedError")) {
          errorHint = "❌ Camera doesn't support this resolution. Try switching camera.";
        } else if (errorMsg.includes("AbortError")) {
          errorHint = "❌ Camera operation interrupted. Try refreshing the page.";
        } else if (errorMsg.includes("initialization")) {
          errorHint = "❌ Camera initialization failed. Try refreshing and retrying.";
        }
        
        setError(errorHint);
        toast.error(errorHint);
        scannerRunningRef.current = false;
        html5QrcodeRef.current = null;
      } finally {
        setIsStarting(false);
      }
    },
    [computeQrbox, onScanSuccess, startAnalysisLoop]
  );

  useEffect(() => {
    // ✅ FIXED: Match both /scan (borrower) and /staff/scan (staff) routes
    const isScanPage = location.pathname === "/scan" || location.pathname === "/staff/scan";
    if (!isScanPage) return;
    isUnmountedRef.current = false;

    (async () => {
      try {
        // ✅ FIXED: Wait for DOM to be fully ready BEFORE accessing elements
        console.log("⏳ Waiting for DOM to be fully ready...");
        await new Promise(resolve => {
          if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', resolve, { once: true });
          } else {
            // Use requestAnimationFrame for layout calculations
            requestAnimationFrame(() => {
              setTimeout(resolve, 100);
            });
          }
        });
        console.log("✅ DOM is ready");

        // ✅ Extra safety check - ensure qr-root exists
        const qrRoot = document.getElementById("qr-root");
        if (!qrRoot) {
          throw new Error("qr-root element still not available after DOM ready. Page structure may be incorrect.");
        }
        console.log("✅ qr-root element is available");

        // Request camera permission first
        console.log("📷 Requesting camera access with relaxed constraints...");
        try {
          await navigator.mediaDevices.getUserMedia({ 
            video: {
              facingMode: { ideal: "environment" },
              width: { min: 320, ideal: 640, max: 1280 },
              height: { min: 240, ideal: 480, max: 720 }
            }
          });
        } catch (e) {
          console.warn("⚠️ Relaxed constraints failed, trying basic video...", e.message);
          // Fallback to very basic request
          await navigator.mediaDevices.getUserMedia({ video: true });
        }

        console.log("✅ Camera access granted");
        
        // Enumerate cameras
        let devices = await Html5Qrcode.getCameras();
        console.log("📋 Cameras detected:", devices.length, devices);
        
        // If no cameras detected, retry after delay
        if (!devices.length) {
          console.warn("⚠️ First enumeration returned no cameras, retrying after delay...");
          await new Promise(resolve => setTimeout(resolve, 1500));
          devices = await Html5Qrcode.getCameras();
          console.log("📋 Cameras after retry:", devices.length, devices);
        }
        
        if (!devices.length) {
          throw new Error("No cameras detected by Html5Qrcode after retries");
        }
        
        setCameraDevices(devices);

        // Select preferred camera
        let preferred =
          devices.find((d) => /back|rear|environment/i.test(d.label)) || devices[0];
        if (preferred) {
          console.log("🎯 Preferred camera selected:", preferred);
          setActiveCameraId(preferred.id);
          const isFront = /front|user|facing|internal/i.test(preferred.label);
          setIsFrontCamera(isFront);
          setIsFlipped(isFront);
          
          // ✅ FIXED: Extra delay before starting scanner to ensure all DOM setup is done
          console.log("⏳ Waiting before starting scanner...");
          await new Promise(resolve => setTimeout(resolve, 500));
          
          await startScanner(preferred.id);
        }
      } catch (err) {
        console.error("❌ Camera initialization failed:", err);
        const errMsg = err?.message || String(err);
        
        let errorHint = "❌ Cannot access camera. Check permissions.";
        if (errMsg.includes("NotAllowedError") || errMsg.includes("Permission")) {
          errorHint = "❌ Camera permission denied. Please enable camera in browser settings.";
        } else if (errMsg.includes("NotFoundError") || errMsg.includes("no devices")) {
          errorHint = "❌ No camera found on this device.";
        } else if (errMsg.includes("NotReadableError") || errMsg.includes("already in use")) {
          errorHint = "❌ Camera is already in use by another application.";
        } else if (errMsg.includes("InsecureContextError")) {
          errorHint = "❌ Camera requires HTTPS (except localhost).";
        } else if (errMsg.includes("qr-root")) {
          errorHint = "❌ Page layout error. Try refreshing the page.";
        }
        
        setError(errorHint);
      }
    })();

    return () => {
      isUnmountedRef.current = true;
      // ✅ CRITICAL: Ensure stopScanner completes before unmounting
      // Don't use await here, but ensure the async operation isn't interrupted
      stopScanner().catch(e => {
        console.warn("⚠️ Error during cleanup stopScanner:", e.message);
      });
      stopAnalysisLoop();
    };
    // ✅ CRITICAL: Only depend on location.pathname, not the callback functions
    // Callback functions are created inside the effect, so don't include them in dependencies
  }, [location.pathname]);

  const handleRetry = async () => {
    console.log("🔄 Retrying camera access...");
    setError("");
    await stopScanner();
    // ✅ CRITICAL: Wait longer before restarting to ensure complete cleanup
    await new Promise(resolve => setTimeout(resolve, 1500));
    await startScanner(activeCameraId);
  };

  const handleSwitchCamera = async () => {
    if (!cameraDevices.length) return;
    const idx = cameraDevices.findIndex((d) => d.id === activeCameraId);
    const nextIdx = idx === -1 ? 0 : (idx + 1) % cameraDevices.length;
    const nextDevice = cameraDevices[nextIdx];
    const nextId = nextDevice.id;
    setActiveCameraId(nextId);
    // Auto-detect if next camera is front-facing
    const isFront = /front|user|facing|internal/i.test(nextDevice.label);
    setIsFrontCamera(isFront);
    setIsFlipped(isFront); // Auto-flip if front camera
    setError("");
    await stopScanner();
    // ✅ CRITICAL: Wait longer before starting new camera (same as retry)
    await new Promise(resolve => setTimeout(resolve, 1500));
    await startScanner(nextId);
  };

  // ✅ Submit borrow request directly from scanner
  const handleSubmit = async () => {
    if (cart.length === 0) {
      toast.error("Your cart is empty");
      return;
    }

    setSubmitting(true);
    try {
      // ✅ Use same submitBorrowRequest as BorrowCart with skipNavigation
      const result = await submitBorrowRequest({ skipNavigation: true });
      if (result?.request_id) {
        setCurrentRequestId(result.request_id);
      } else if (requestId) {
        setCurrentRequestId(requestId);
      }
      // Refresh available items after successful submission
      await refreshAvailableItemsFromServer();
      // Open camera modal after successful submission
      setPhotoCaptureOpen(true);
      setSubmitting(false);
    } catch (err) {
      console.error("Submit error:", err);
      toast.error("Failed to submit request. Please try again.");
      setSubmitting(false);
    }
  };

  const handlePhotosCaptured = (photos) => {
    toast.success(`✅ ${photos.length} photo(s) captured successfully!`);
    // Navigate back to previous page and re-enable sidebar
    setSidebarOpen(true);
    navigate(-1);
  };

  const handlePhotosSkipped = () => {
    // Allow user to skip photos and go back to previous page
    setSidebarOpen(true);
    navigate(-1);
  };

  return (
    <>
      {/* ✅ STEP 6: Global CSS for scan animation */}
      <style>{`
        @keyframes scan {
          0% { transform: translateY(0); }
          100% { transform: translateY(256px); }
        }
      `}</style>

      {/* ✅ STEP 1: 70/30 Split Layout - Dark Theme */}
      <div className="h-screen flex bg-gray-900 gap-4 p-4">
        
        {/* LEFT (2/3): SCANNER - Camera View */}
        <div className="w-2/3 flex flex-col gap-4">
          
          {/* ✅ STEP 2.1: Scanner Container */}
          <div className="bg-black rounded-xl h-full relative overflow-hidden shadow-lg">
            
            {/* Scan Field Container */}
            <div
              id="qr-root"
              ref={overlayRef}
              className="w-full h-full"
              style={{
                transform: isFlipped ? "scaleX(-1)" : "scaleX(1)",
              }}
            />

            {/* ✅ STEP 2.2: Scan Guide Frame */}
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="w-64 h-64 border-4 border-white/80 rounded-lg animate-pulse" />
            </div>

            {/* ✅ STEP 2.3: Instruction Text */}
            <div className="absolute top-8 left-0 right-0 text-center text-white font-semibold text-lg opacity-90">
              Align QR code inside the box
            </div>

            {/* ✅ STEP 2.4: Scanner Controls (Bottom Center) */}
            <div className="absolute bottom-4 left-1/2 transform -translate-x-1/2 flex gap-3 bg-black/60 backdrop-blur-sm rounded-full px-4 py-3">
              <button
                onClick={() => {
                  setIsFlipped(!isFlipped);
                  toast.success(!isFlipped ? "🔄 Camera mirrored" : "🔄 Camera normal");
                }}
                className="bg-blue-600 hover:bg-blue-700 text-white p-2 rounded-full transition"
                title="Mirror camera"
              >
                <RefreshCw size={18} />
              </button>

              {cameraDevices.length > 1 && (
                <button
                  onClick={handleSwitchCamera}
                  className="bg-purple-600 hover:bg-purple-700 text-white p-2 rounded-full transition"
                  title="Switch camera"
                >
                  <Camera size={18} />
                </button>
              )}

              <button
                onClick={() => setAiAssistEnabled(!aiAssistEnabled)}
                className={`text-white p-2 rounded-full transition ${
                  aiAssistEnabled
                    ? "bg-yellow-600 hover:bg-yellow-700"
                    : "bg-gray-600 hover:bg-gray-700"
                }`}
                title="Toggle AI assist"
              >
                <span className="text-sm font-bold">⚡</span>
              </button>

              <button
                onClick={handleRetry}
                className="bg-gray-600 hover:bg-gray-700 text-white p-2 rounded-full transition"
                title="Retry scan"
              >
                <RefreshCw size={18} />
              </button>
            </div>

            {/* ✅ STEP 6.2: Scan Flash Effect */}
            {scanFlash && (
              <div className="absolute inset-0 bg-green-400/30 animate-pulse pointer-events-none rounded-xl" />
            )}

            {/* Starting Overlay */}
            {isStarting && (
              <div className="absolute inset-0 bg-black/70 flex items-center justify-center z-20 rounded-xl">
                <div className="flex flex-col items-center gap-3">
                  <RotateCw className="animate-spin text-green-400" size={40} />
                  <p className="text-white font-medium">Starting camera...</p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT (1/3): INFO PANELS - Dark Cards */}
        <div className="w-1/3 flex flex-col gap-4 overflow-y-auto">
          
          {/* A. Error Alert */}
          {error && (
            <div className="bg-red-500/20 border border-red-500 rounded-lg p-4">
              <p className="text-red-200 text-sm font-medium">{error}</p>
            </div>
          )}

          {/* B. Last Scanned Item Card */}
          {lastScannedItem && (
            <div className="bg-gray-800 border-l-4 border-green-500 rounded-lg p-4 shadow-md">
              <p className="text-gray-300 text-xs uppercase tracking-wider mb-2">Last Scanned</p>
              <p className="text-white font-bold text-lg">{lastScannedItem.name}</p>
              <div className="mt-3 space-y-1 text-xs text-gray-400">
                <p>Category: <span className="text-gray-200">{lastScannedItem.category}</span></p>
                {lastScannedItem.size !== "N/A" && (
                  <p>Size: <span className="text-gray-200">{lastScannedItem.size}</span></p>
                )}
                <p className="text-green-400 font-semibold">✓ Added to cart</p>
              </div>
            </div>
          )}

          {/* C. Cart Panel */}
          <div className="bg-gray-800 rounded-lg p-4 shadow-md flex-1 flex flex-col">
            <p className="text-gray-300 text-xs uppercase tracking-wider font-semibold mb-3">Borrow Cart</p>
            <div className="flex-1 overflow-y-auto space-y-2">
              {cart && cart.length > 0 ? (
                cart.map((item, idx) => (
                  <div key={item.unitId} className="bg-gray-700/50 rounded p-2 text-xs flex justify-between items-center group">
                    <div className="flex-1">
                      <p className="text-white font-medium truncate">{idx + 1}. {item.name}</p>
                      <p className="text-gray-400">{item.size || "—"}</p>
                    </div>
                    <button
                      onClick={() => {
                        removeFromCart(item.unitId);
                        toast.success(`Removed ${item.name}`);
                      }}
                      className="p-1 text-red-400 hover:text-red-300 opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Remove from cart"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))
              ) : (
                <p className="text-gray-500 text-center py-4">No items yet</p>
              )}
            </div>
            <div className="mt-3 pt-3 border-t border-gray-700 flex gap-2">
              <button
                onClick={() => {
                  setSidebarOpen(true);
                  navigate("/borrow-cart");
                }}
                className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold py-2 rounded transition"
              >
                View Cart ({cart?.length || 0})
              </button>
              <button
                onClick={() => {
                  setSidebarOpen(true);
                  navigate(-1);
                }}
                className="flex-1 bg-gray-700 hover:bg-gray-600 text-white text-xs font-bold py-2 rounded transition"
              >
                Back
              </button>
            </div>
          </div>

          {/* D. System Status Panel */}
          <div className="bg-gray-800 rounded-lg p-4 space-y-2 shadow-md">
            <p className="text-gray-300 text-xs uppercase tracking-wider font-semibold">System Status</p>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between items-center">
                <span className="text-gray-400">Camera</span>
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 bg-green-500 rounded-full"></span>
                  <span className="text-green-400">Active</span>
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-gray-400">Session</span>
                <span className="flex items-center gap-1">
                  <span className="text-yellow-400">⏳</span>
                  <span className="text-yellow-400">Ready</span>
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-gray-400">AI Assist</span>
                <span className={`flex items-center gap-1 ${aiAssistEnabled ? 'text-green-400' : 'text-gray-400'}`}>
                  <span className={`w-2 h-2 rounded-full ${aiAssistEnabled ? 'bg-green-500' : 'bg-gray-600'}`}></span>
                  <span>{aiAssistEnabled ? 'Enabled' : 'Disabled'}</span>
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-gray-400">Items Scanned</span>
                <span className="text-blue-400 font-semibold">{cart.length}</span>
              </div>
            </div>
          </div>

          {/* E. Recent Scans History */}
          {scanHistory && scanHistory.length > 0 && (
            <div className="bg-gray-800 rounded-lg p-4 shadow-md">
              <p className="text-gray-300 text-xs uppercase tracking-wider font-semibold mb-3">Recent Scans</p>
              <div className="space-y-2 max-h-32 overflow-y-auto">
                {scanHistory.map((item, idx) => (
                  <div key={idx} className="bg-gray-700/50 rounded p-2 text-xs">
                    <p className="text-white font-medium truncate">{item}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Error Modal (Keep for critical errors) */}
      {error && error.includes("Unable to access camera") && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg max-w-sm w-full">
            <div className="p-6 text-center">
              <AlertCircle className="mx-auto text-red-500 mb-4" size={48} />
              <h2 className="text-xl font-bold text-gray-900 mb-2">Camera Error</h2>
              <p className="text-gray-600 text-sm mb-6">{error}</p>
              <button
                onClick={handleRetry}
                className="w-full bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg font-medium transition"
              >
                Retry
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Camera Capture Modal - Shows after successful submission */}
      <BorrowPhotoCaptureModal
        isOpen={photoCaptureOpen}
        requestId={currentRequestId || requestId}
        onClose={() => {
          setPhotoCaptureOpen(false);
          handlePhotosSkipped();
        }}
        onPhotosCaptured={handlePhotosCaptured}
        itemCount={cart.length}
        addToCart={addToCart}
        borrowerId={user?.id}
      />

      {/* Add to Cart Success Modal */}
      <AddToCartModal
        isOpen={showAddToCartModal}
        onClose={() => setShowAddToCartModal(false)}
        itemName={addedItemName}
      />
    </>
  );
}