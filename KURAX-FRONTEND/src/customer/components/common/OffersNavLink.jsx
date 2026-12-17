import { Sparkles } from "lucide-react";
import { Link } from "react-router-dom";

export default function OffersNavLink({ onClick }) {
  return (
    <Link
      to="/offers"
      onClick={onClick}
      aria-label="Our Offers — hot offers"
      className="relative inline-flex shrink-0 self-center items-center gap-1.5 whitespace-nowrap rounded-full bg-gradient-to-r from-[#eab308] via-[#f59e0b] to-[#eab308] px-4 py-1.5 text-[11px] font-bold text-neutral-950 shadow-md shadow-[#eab308]/30 transition-transform duration-200 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#eab308] sm:text-[15px]"
    >
      <Sparkles aria-hidden="true" size={14} strokeWidth={2.5} />
      <span>Our Offers</span>
      <span className="absolute -right-1.5 -top-2 inline-flex items-center gap-1 rounded-full bg-neutral-950 px-1.5 py-0.5 text-[9px] font-bold uppercase leading-none text-[#eab308]">
        <span aria-hidden="true" className="h-1 w-1 animate-pulse rounded-full bg-[#eab308]" />
        HOT
      </span>
    </Link>
  );
}
