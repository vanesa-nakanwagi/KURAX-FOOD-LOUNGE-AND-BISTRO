import React, { useEffect, useMemo, useRef, useState } from "react";
import { Trophy } from "lucide-react";

const CONFETTI_COLORS = ["#facc15", "#f97316", "#22c55e", "#38bdf8", "#f472b6", "#ffffff"];
const CONFETTI = Array.from({ length: 28 }, (_, index) => ({
  color: CONFETTI_COLORS[index % CONFETTI_COLORS.length],
  x: `${((index * 37) % 180) - 90}px`,
  y: `${-35 - ((index * 29) % 115)}px`,
  rotation: `${(index % 2 ? 1 : -1) * (180 + (index * 17) % 360)}deg`,
  delay: `${(index % 7) * 35}ms`,
}));

function formatUGX(value) {
  return `UGX ${Number(value || 0).toLocaleString()}`;
}

export default function TargetAchievementCelebration({
  staffId,
  period,
  target,
  revenue,
  enabled = true,
}) {
  const targetAmount = Number(target) || 0;
  const currentRevenue = Number(revenue) || 0;
  const achieved = enabled && targetAmount > 0 && currentRevenue >= targetAmount;
  const storageKey = useMemo(
    () => `kurax_target_celebrated:${staffId || "staff"}:${period}:${targetAmount}`,
    [staffId, period, targetAmount]
  );
  const celebratedKeys = useRef(new Set());
  const [burstKey, setBurstKey] = useState(null);
  const excess = Math.max(0, currentRevenue - targetAmount);

  useEffect(() => {
    if (!achieved || celebratedKeys.current.has(storageKey)) return;
    celebratedKeys.current.add(storageKey);

    let alreadyCelebrated = false;
    try {
      alreadyCelebrated = window.localStorage.getItem(storageKey) === "true";
    } catch (error) {
      console.error("Could not check saved target celebration:", error);
    }

    if (alreadyCelebrated) return;

    try {
      window.localStorage.setItem(storageKey, "true");
    } catch (error) {
      console.error("Could not save target celebration:", error);
    }
    setBurstKey(storageKey);
  }, [achieved, storageKey]);

  if (!achieved) return null;

  return (
    <div className="relative mt-3 overflow-hidden rounded-xl border border-yellow-200/50 bg-black/15 px-3 py-2.5 text-center text-white">
      {burstKey === storageKey && (
        <div key={burstKey} aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
          <style>{`
            @keyframes kurax-target-confetti {
              0% { opacity: 1; transform: translate(0, 0) rotate(0) scale(1); }
              100% { opacity: 0; transform: translate(var(--confetti-x), var(--confetti-y)) rotate(var(--confetti-rotation)) scale(.45); }
            }
          `}</style>
          {CONFETTI.map((piece, index) => (
            <span
              key={index}
              className="absolute left-1/2 top-1/2 h-2 w-1 rounded-sm"
              style={{
                backgroundColor: piece.color,
                "--confetti-x": piece.x,
                "--confetti-y": piece.y,
                "--confetti-rotation": piece.rotation,
                animation: `kurax-target-confetti 950ms cubic-bezier(.15,.7,.35,1) ${piece.delay} both`,
              }}
            />
          ))}
        </div>
      )}
      <div className="relative z-10 flex items-center justify-center gap-2">
        <Trophy size={20} className="shrink-0 animate-pulse text-yellow-300 drop-shadow-[0_0_8px_rgba(253,224,71,0.9)]" />
        <p className="text-xs font-black uppercase tracking-wide text-yellow-200 sm:text-sm">
          TARGET SMASHED! 🎉
        </p>
      </div>
      <p className="relative z-10 mt-1 text-[10px] font-semibold text-white/85">
        {formatUGX(excess)} above target
      </p>
    </div>
  );
}
