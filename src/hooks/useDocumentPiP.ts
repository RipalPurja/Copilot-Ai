import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';

interface DocumentPiPWindow extends Window {
  document: Document;
}

interface DocumentPiPOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
}

interface DocumentPiPAPI {
  requestWindow: (options?: DocumentPiPOptions) => Promise<DocumentPiPWindow>;
}

export function useDocumentPiP() {
  const [pipContainer, setPipContainer] = useState<HTMLElement | null>(null);
  const pipWindowRef = useRef<DocumentPiPWindow | null>(null);

  const isPiPSupported =
    typeof window !== 'undefined' &&
    'documentPictureInPicture' in window &&
    Boolean(
      (window as unknown as { documentPictureInPicture?: DocumentPiPAPI })
        .documentPictureInPicture
    );

  const closePiP = useCallback(() => {
    if (pipWindowRef.current) {
      try {
        pipWindowRef.current.close();
      } catch {
        // ignore
      }
      pipWindowRef.current = null;
    }
    setPipContainer(null);
  }, []);

  const openPiP = useCallback(async () => {
    if (!isPiPSupported) return;
    if (pipWindowRef.current) {
      closePiP();
      return;
    }

    try {
      const api = (window as unknown as { documentPictureInPicture: DocumentPiPAPI })
        .documentPictureInPicture;

      let pipWin: DocumentPiPWindow;
      try {
        pipWin = await api.requestWindow({
          width: 410,
          height: 560,
          disallowReturnToOpener: true,
        });
      } catch {
        pipWin = await api.requestWindow({ width: 410, height: 560 });
      }

      pipWindowRef.current = pipWin;
      pipWin.document.title = 'Meeting Notes';
      pipWin.document.documentElement.className = 'dark';
      pipWin.document.documentElement.style.colorScheme = 'dark';

      // Mirror external stylesheet links (Google Fonts + compiled CSS) and inline Vite styles
      Array.from(document.querySelectorAll('link[rel="stylesheet"]')).forEach((el) => {
        const linkEl = el as HTMLLinkElement;
        if (!linkEl.href) return;
        const copy = pipWin.document.createElement('link');
        copy.rel = 'stylesheet';
        copy.href = linkEl.href;
        pipWin.document.head.appendChild(copy);
      });

      Array.from(document.styleSheets).forEach((sheet) => {
        try {
          if (!sheet.href && sheet.cssRules) {
            const style = pipWin.document.createElement('style');
            style.textContent = Array.from(sheet.cssRules)
              .map((rule) => rule.cssText)
              .join('\n');
            pipWin.document.head.appendChild(style);
          }
        } catch {
          // Cross-origin stylesheet skipped (covered by link[rel="stylesheet"] above)
        }
      });

      pipWin.document.body.className =
        'bg-[#090d16] text-slate-100 antialiased overflow-hidden m-0 p-0 select-text';

      const mount = pipWin.document.createElement('div');
      mount.className = 'h-screen w-screen flex flex-col overflow-hidden';
      pipWin.document.body.appendChild(mount);
      setPipContainer(mount);

      pipWin.addEventListener('pagehide', () => {
        pipWindowRef.current = null;
        setPipContainer(null);
      });
    } catch {
      setPipContainer(null);
    }
  }, [closePiP, isPiPSupported]);

  useEffect(() => {
    return () => {
      closePiP();
    };
  }, [closePiP]);

  const renderPiP = useCallback(
    (children: ReactNode) => {
      if (!pipContainer) return null;
      return createPortal(children, pipContainer);
    },
    [pipContainer]
  );

  return {
    isPiPSupported,
    isPiPOpen: Boolean(pipContainer),
    openPiP,
    closePiP,
    renderPiP,
  };
}
