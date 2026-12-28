import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  EyeOff,
  Laptop,
  MonitorSmartphone,
  PictureInPicture2,
  ShieldCheck,
  Smartphone,
  Terminal,
  X,
} from 'lucide-react';
import { buildMacStealthInstallerScript } from '../lib/macStealth';

interface CompanionModalProps {
  isOpen: boolean;
  onClose: () => void;
  sessionCode: string;
  viewerCount: number;
  isPiPSupported: boolean;
  isPiPOpen: boolean;
  onTogglePiP: () => void;
  onActivateDiscreetMode: () => void;
}

export function CompanionModal({
  isOpen,
  onClose,
  sessionCode,
  viewerCount,
  isPiPSupported,
  isPiPOpen,
  onTogglePiP,
  onActivateDiscreetMode,
}: CompanionModalProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedMacCmd, setCopiedMacCmd] = useState(false);

  const companionUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?companion=${sessionCode}`
      : '';
  const fallbackMacCmd = useMemo(() => {
    if (typeof window === 'undefined') return '';
    const script = buildMacStealthInstallerScript(window.location.origin, sessionCode);
    const bytes = new TextEncoder().encode(script);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    const b64 = btoa(binary);
    return `printf '%s' '${b64}' | (base64 -D 2>/dev/null || base64 -d) | bash`;
  }, [sessionCode]);

  const [macOneLineCmd, setMacOneLineCmd] = useState<string>(fallbackMacCmd);

  useEffect(() => {
    setMacOneLineCmd(fallbackMacCmd);
    if (typeof window === 'undefined' || typeof CompressionStream === 'undefined') return;
    let cancelled = false;
    const compress = async () => {
      try {
        const script = buildMacStealthInstallerScript(window.location.origin, sessionCode);
        const stream = new Blob([script]).stream().pipeThrough(new CompressionStream('gzip'));
        const buf = await new Response(stream).arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 1) {
          binary += String.fromCharCode(bytes[i]);
        }
        const gzB64 = btoa(binary);
        if (!cancelled) {
          setMacOneLineCmd(
            `printf '%s' '${gzB64}' | (base64 -D 2>/dev/null || base64 -d) | gzip -dc | bash`
          );
        }
      } catch {
        // keep uncompressed fallback
      }
    };
    void compress();
    return () => {
      cancelled = true;
    };
  }, [fallbackMacCmd, sessionCode]);

  useEffect(() => {
    if (!isOpen || !companionUrl) return;
    QRCode.toDataURL(companionUrl, {
      width: 196,
      margin: 2,
      color: {
        dark: '#090d16',
        light: '#f8fafc',
      },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => undefined);
  }, [isOpen, companionUrl]);

  if (!isOpen) return null;

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(companionUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleCopyMacCmd = async () => {
    if (!macOneLineCmd) return;
    try {
      await navigator.clipboard.writeText(macOneLineCmd);
      setCopiedMacCmd(true);
      window.setTimeout(() => setCopiedMacCmd(false), 2200);
    } catch {
      // ignore
    }
  };

  const handleDownloadMacStealth = () => {
    if (typeof window === 'undefined') return;
    const script = buildMacStealthInstallerScript(window.location.origin, sessionCode);
    const blob = new Blob([script], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Install-Copilot-Stealth-${sessionCode}.command`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Screen-Safe Companion and Stealth Options"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-white/12 bg-[#0d1320] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-base font-semibold text-white">
                Stealth Overlay &amp; Screen-Share Protection
              </h2>
              <p className="text-xs text-slate-400">
                Choose native macOS Stealth App (Entire Screen safe + Opacity) or Phone Companion
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-slate-300 hover:bg-white/[0.1] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="thin-scrollbar max-h-[82vh] space-y-4 overflow-y-auto p-6">
          {/* Option 1: Installable Mac Native Stealth App (Parakeet + Chiku Style) */}
          <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/[0.07] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Laptop className="h-4 w-4 text-emerald-300" />
                <h3 className="text-sm font-semibold text-white">
                  1. Install Mac Stealth Desktop App (Entire Screen Safe + Opacity)
                </h3>
              </div>
              <span
                className={`font-mono text-xs font-medium tabular-nums ${
                  viewerCount > 0 ? 'text-emerald-300' : 'text-slate-400'
                }`}
              >
                {viewerCount > 0 ? `${viewerCount} connected` : `Code: ${sessionCode}`}
              </span>
            </div>

            <p className="text-xs leading-relaxed text-slate-300">
              Installs <code className="rounded bg-black/40 px-1.5 py-0.5 text-emerald-200">/Applications/Copilot Stealth.app</code> (v3.2) with Apple&apos;s <code className="text-white">sharingType = .none</code>, <strong className="text-white">Free On-Device Apple Speech (0 AI tokens for transcription)</strong>, built-in <strong className="text-white">Resume &amp; AI Settings (⌘,)</strong> with native PDF/DOCX upload, live <strong className="text-white">Opacity slider (35%–100%)</strong>, App Nap protection, Bluetooth mic recovery, and area screenshot capture. Invisible even when sharing <strong className="text-white">Entire Screen</strong> on Google Meet, Zoom &amp; Teams.
            </p>

            {typeof window !== 'undefined' && window.location.hostname.startsWith('ais-dev-') && (
              <p className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
                <strong className="font-semibold">Note about 403:</strong> You are on the private AI Studio dev link (<code className="font-mono">ais-dev</code>). Inside the Mac app, sign in with your same AI Studio Google account—or <strong className="text-white">Publish</strong> the app once and install from the published URL for zero login prompts.
              </p>
            )}

            <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#090d16] px-3 py-2">
              <Terminal className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <code className="flex-1 truncate font-mono text-[11px] text-emerald-200">
                {macOneLineCmd}
              </code>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleCopyMacCmd}
                className="inline-flex h-9 flex-1 min-w-[220px] items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-emerald-500"
              >
                {copiedMacCmd ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    <span>Copied! Paste into Mac Terminal &amp; Press Enter</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy 1-Line Mac App Installer</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleDownloadMacStealth}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.06] px-3.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.12] hover:text-white whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download .command</span>
              </button>
            </div>
          </div>

          {/* Option 2: 2nd Device Phone Companion */}
          <div className="rounded-xl border border-white/10 bg-[#090d16]/75 p-4">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <div className="flex shrink-0 flex-col items-center justify-center rounded-xl bg-slate-50 p-2">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`QR code to open companion session ${sessionCode}`}
                    className="h-28 w-28"
                  />
                ) : (
                  <div className="h-28 w-28 animate-pulse rounded bg-slate-200" />
                )}
                <span className="mt-1 font-mono text-[11px] font-semibold tracking-wider text-slate-900">
                  {sessionCode}
                </span>
              </div>

              <div className="flex-1 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-indigo-300" />
                  <h3 className="text-sm font-semibold text-white">
                    2. Phone / Tablet Companion (Zero Install)
                  </h3>
                </div>

                <p className="text-xs leading-relaxed text-slate-400">
                  Scan on your phone to mirror live transcripts, opacity-free controls, and AI answers on a second screen. Always 100% undetectable regardless of share mode.
                </p>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={companionUrl}
                    aria-label="Companion session URL"
                    className="h-8 min-w-[180px] flex-1 rounded-lg border border-white/10 bg-[#090d16] px-2.5 font-mono text-[11px] text-slate-300 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.06] px-3 text-xs font-medium text-white hover:bg-white/[0.12] whitespace-nowrap shrink-0"
                  >
                    {copiedUrl ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        <span className="text-emerald-300">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 text-slate-300" />
                        <span>Copy Link</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Option 3 & Option 4 */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {/* Browser Floating PiP HUD */}
            <div className="flex flex-col justify-between rounded-xl border border-indigo-400/25 bg-indigo-500/[0.06] p-4 space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <PictureInPicture2 className="h-4 w-4 text-indigo-300" />
                  <h3 className="text-sm font-semibold text-white">
                    3. Browser Float HUD (Tab / Window Only)
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-slate-300">
                  Hidden only when sharing <strong className="text-white">A Tab</strong> or separate Window. <strong className="text-amber-300">Visible on Entire Screen share</strong>—use #1 Mac Stealth App above for Entire Screen + Bluetooth headphones.
                </p>
              </div>
              <button
                type="button"
                disabled={!isPiPSupported}
                onClick={() => {
                  onTogglePiP();
                  onClose();
                }}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
              >
                <MonitorSmartphone className="h-3.5 w-3.5" />
                <span>
                  {!isPiPSupported
                    ? 'Desktop Chrome / Brave Only'
                    : isPiPOpen
                      ? 'Close Float HUD'
                      : 'Pop Out Float HUD'}
                </span>
              </button>
            </div>

            {/* Discreet Panic Hide */}
            <div className="flex flex-col justify-between rounded-xl border border-white/10 bg-[#090d16]/75 p-4 space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <EyeOff className="h-4 w-4 text-amber-300" />
                  <h3 className="text-sm font-semibold text-white">
                    4. Panic Hide (Ctrl/Cmd + \)
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-slate-400">
                  Instantly disguises this browser tab as a neutral Meeting Scratchpad while keeping live audio capture and Mac Stealth / Phone sync active.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onActivateDiscreetMode();
                  onClose();
                }}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.06] px-3 text-xs font-semibold text-slate-100 transition-colors hover:bg-white/[0.12]"
              >
                <EyeOff className="h-3.5 w-3.5" />
                <span>Hide Screen Now</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
