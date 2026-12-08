import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeBoxProps {
  value: string;
  size?: number;
  label?: string;
}

export function QrCodeBox({ value, size = 128, label }: QrCodeBoxProps) {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, {
      width: size * 2,
      margin: 1,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [value, size]);

  return (
    <div className="inline-flex flex-col items-center gap-1.5 bg-white p-2.5 border border-slate-200 rounded-lg">
      {dataUrl ? (
        <img
          src={dataUrl}
          width={size}
          height={size}
          alt={label || `QR code for ${value}`}
          className="block rounded-sm"
        />
      ) : (
        <div
          style={{ width: size, height: size }}
          className="bg-slate-100 rounded"
        />
      )}
      {label && (
        <span className="text-[11px] font-mono text-slate-600 tabular-nums">{label}</span>
      )}
    </div>
  );
}
