import { CircleDot } from 'lucide-react';

export default function Brand({ compact = false }) {
  return (
    <div className="flex items-center gap-3" aria-label="Krikbuzz Live">
      <span className="grid h-11 w-11 place-items-center rounded-2xl bg-lime text-ink shadow-lg shadow-lime/10">
        <CircleDot size={23} strokeWidth={2.5} />
      </span>
      <span className="leading-tight">
        <span className="block text-sm font-black tracking-[0.16em] text-white">KRIKBUZZ</span>
        {!compact && <span className="mt-1 block text-[10px] font-bold tracking-[0.28em] text-lime">LIVE</span>}
      </span>
    </div>
  );
}
