import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

interface DrawnSlipCardProps {
  text: string;
  onConfirmDone?: () => void;
  showConfirmButton?: boolean;
  isBusy?: boolean;
}

export const DrawnSlipCard: React.FC<DrawnSlipCardProps> = ({
  text,
  onConfirmDone,
  showConfirmButton = false,
  isBusy = false,
}) => {
  const [isPeeking, setIsPeeking] = useState(true);

  return (
    <div className="animate-slip-unfold pixel-card relative bg-[#f3e3c3] p-4 sm:p-5">
      {/* Pixel corner pins */}
      <span className="absolute top-1.5 left-1.5 w-2 h-2 bg-[#2b1d14]" aria-hidden="true" />
      <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-[#2b1d14]" aria-hidden="true" />
      <span className="absolute bottom-1.5 left-1.5 w-2 h-2 bg-[#2b1d14]" aria-hidden="true" />
      <span className="absolute bottom-1.5 right-1.5 w-2 h-2 bg-[#2b1d14]" aria-hidden="true" />

      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <span className="font-pixel-display text-[10px] sm:text-xs text-[#2b1d14]">
          YOUR SECRET SLIP
        </span>
        <button
          type="button"
          onClick={() => setIsPeeking((prev) => !prev)}
          className="pixel-btn-sm min-h-[44px] bg-[#fbf4e4] px-3 font-pixel-body text-xs font-bold text-[#2b1d14]"
        >
          {isPeeking ? (
            <>
              <EyeOff className="w-4 h-4" />
              Hide Slip
            </>
          ) : (
            <>
              <Eye className="w-4 h-4" />
              Tap to Peek
            </>
          )}
        </button>
      </div>

      <button
        type="button"
        onClick={() => setIsPeeking((prev) => !prev)}
        className="w-full cursor-pointer border-2 border-dashed border-[#5c4030] bg-[#fffdf7] px-4 py-6 text-center select-none"
      >
        <p
          className={`font-pixel-slip text-2xl sm:text-3xl leading-snug text-[#2b1d14] break-words transition-all duration-150 ${
            isPeeking ? 'blur-none opacity-100' : 'blur-md opacity-35'
          }`}
        >
          {text}
        </p>
        {!isPeeking && (
          <p className="mt-2 font-pixel-body text-[11px] text-[#5c4030]">
            Tap to reveal your drawn paper
          </p>
        )}
      </button>

      {showConfirmButton && onConfirmDone && (
        <button
          type="button"
          disabled={isBusy}
          onClick={onConfirmDone}
          className="pixel-btn pixel-btn-primary mt-4 w-full bg-[#4e8a5b] px-4 py-3 font-pixel-display text-[10px] sm:text-xs text-[#fbf4e4]"
        >
          Done / Pass Bowl
        </button>
      )}
    </div>
  );
};
