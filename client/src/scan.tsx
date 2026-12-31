// Camera QR scanner: the browser's own detector where it exists, else a small JavaScript decoder.
import { useEffect, useRef, useState } from 'react';
import { Notice } from './ui';

declare class BarcodeDetector { constructor(o: { formats: string[] }); detect(s: CanvasImageSource): Promise<{ rawValue: string }[]> }

export function Scanner({ onResult, hint }: { onResult: (text: string) => void; hint?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const latest = useRef(onResult);
  latest.current = onResult;
  useEffect(() => {
    let stream: MediaStream | undefined, timer: number | undefined, stopped = false;
    void (async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setError('The camera works only over https. Type the code instead.');
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); }
      catch { return setError('Camera not allowed or not found. Type the code instead.'); }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      const v = video.current!;
      v.srcObject = stream;
      await v.play().catch(() => {});
      let native = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      const decode = native ? null : (await import('qr/decode.js')).default;
      const frame = (decodeQR: typeof import('qr/decode.js').default) => {
        const scale = Math.min(1, 640 / v.videoWidth);
        canvas.width = v.videoWidth * scale;
        canvas.height = v.videoHeight * scale;
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        return decodeQR(ctx.getImageData(0, 0, canvas.width, canvas.height));
      };
      let fallback = decode;
      const scan = async () => {
        if (stopped) return;
        let found = '';
        if (v.readyState >= 2 && v.videoWidth) {
          try { found = native ? (await native.detect(v))[0]?.rawValue ?? '' : frame(fallback!); }
          catch { if (native) { native = null; fallback = (await import('qr/decode.js')).default; } /* else: no code in this frame */ }
        }
        if (found && !stopped) { stopped = true; navigator.vibrate?.(80); latest.current(found); return; }
        timer = window.setTimeout(scan, 200);
      };
      void scan();
    })();
    return () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  return <div className="scanner">
    {error ? <Notice kind="warn">{error}</Notice> : <div className="viewfinder"><video ref={video} muted playsInline aria-label="Camera" /></div>}
    {hint && <p>{hint}</p>}
  </div>;
}
