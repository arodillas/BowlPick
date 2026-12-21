import React, { useEffect } from 'react';
import { Copy, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';

interface QrInviteModalProps {
  isOpen: boolean;
  roomCode: string;
  inviteUrl: string;
  onCopyLink: () => void;
  onClose: () => void;
}

export const QrInviteModal: React.FC<QrInviteModalProps> = ({
  isOpen,
  roomCode,
  inviteUrl,
  onCopyLink,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#2b1d14]/65 px-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-modal-title"
    >
      <div
        className="pixel-card w-full max-w-xs sm:max-w-sm p-5 sm:p-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2
              id="qr-modal-title"
              className="font-pixel-display text-[11px] sm:text-xs text-[#2b1d14]"
            >
              SCAN TO JOIN
            </h2>
            <span className="pixel-badge bg-[#f2c17d] px-2 py-0.5 font-pixel-display text-[9px] text-[#2b1d14]">
              {roomCode}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="pixel-btn-sm min-h-[36px] bg-[#f3e3c3] px-2 text-[#2b1d14]"
            aria-label="Close QR invite modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="pixel-panel bg-[#fffdf7] p-4 flex items-center justify-center">
          <QRCodeSVG
            value={inviteUrl}
            size={208}
            bgColor="#fffdf7"
            fgColor="#2b1d14"
            level="M"
            includeMargin
            className="pixel-art w-48 h-48 sm:w-52 sm:h-52"
            shapeRendering="crispEdges"
          />
        </div>

        <p className="font-pixel-body text-[11px] text-[#5c4030] text-center break-all">
          {inviteUrl}
        </p>

        <div className="flex gap-2.5">
          <button
            type="button"
            onClick={onCopyLink}
            className="pixel-btn flex-1 bg-[#f2c17d] px-3 py-2.5 font-pixel-display text-[9px] sm:text-[10px] text-[#2b1d14]"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy Link
          </button>
          <button
            type="button"
            onClick={onClose}
            className="pixel-btn flex-1 bg-[#f3e3c3] px-3 py-2.5 font-pixel-display text-[9px] sm:text-[10px] text-[#2b1d14]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
