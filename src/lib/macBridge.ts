interface WebkitWindow extends Window {
  webkit?: {
    messageHandlers?: {
      stealthControl?: {
        postMessage: (msg: Record<string, unknown>) => void;
      };
    };
  };
  __onNativeMacScreenshot?: (dataUrl: string) => void;
}

export function isNativeMacStealthApp(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as WebkitWindow;
  if (w.webkit?.messageHandlers?.stealthControl) return true;
  return new URLSearchParams(window.location.search).get('macApp') === '1';
}

export function postMacStealthCommand(payload: Record<string, unknown>): boolean {
  if (typeof window === 'undefined') return false;
  const handler = (window as WebkitWindow).webkit?.messageHandlers?.stealthControl;
  if (!handler) return false;
  try {
    handler.postMessage(payload);
    return true;
  } catch {
    return false;
  }
}

export function loadSavedOverlayOpacity(): number {
  try {
    const raw = window.localStorage.getItem('copilot_overlay_opacity');
    const parsed = raw ? Number(raw) : 0.92;
    if (Number.isFinite(parsed) && parsed >= 0.35 && parsed <= 1) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return 0.92;
}

export function saveOverlayOpacity(value: number): void {
  try {
    window.localStorage.setItem('copilot_overlay_opacity', String(value));
  } catch {
    // ignore
  }
}

export function downscaleImageDataUrl(
  dataUrl: string,
  maxWidth = 1600,
  quality = 0.84
): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}
