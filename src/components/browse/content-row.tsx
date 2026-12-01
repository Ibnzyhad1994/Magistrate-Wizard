import { useRef, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { TitleCardSkeleton } from "@/components/browse/title-card-skeleton";
import { useHScroll } from "@/hooks/use-h-scroll";
import { stillColumnVars } from "@/lib/browse-prefs";
import { useUiStore } from "@/store/ui-store";
import { scrollBehavior } from "@/lib/motion";

interface ContentRowProps {
  title: string;
  href?: string;
  children: ReactNode;
  isLoading?: boolean;
  className?: string;
}

/**
 * Horizontally scrolling carousel row — the core Netflix browse metaphor.
 * On mobile the edge chevrons stay available whenever the row overflows,
 * so a magistrate can page tiles without relying only on a swipe. Each
 * tile is 90% of a gallery column at the same tile style and size, so the
 * next one peeks in as the cue that the row scrolls.
 */
export function ContentRow({ title, href, children, isLoading, className }: ContentRowProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const tileSize = useUiStore((s) => s.tileSize);
  const tileStyle = useUiStore((s) => s.tileStyle);
  const { canScrollLeft, canScrollRight } = useHScroll(scrollerRef, [isLoading, children]);

  const handleScroll = (direction: -1 | 1) => {
    const node = scrollerRef.current;
    if (!node) return;
    node.scrollBy({ left: direction * node.clientWidth * 0.8, behavior: scrollBehavior() });
  };

  return (
    <section className={cn("group/row relative space-y-3", className)}>
      <div className="browse-gutter flex items-baseline justify-between">
        {href ? (
          // A 44px target below lg; the negative margins keep the row's
          // height, so only the tappable area grows.
          <Link
            to={href}
            className="-my-2.5 inline-flex min-h-11 items-center gap-2 rounded-sm text-title text-foreground transition-colors hover:text-foreground/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:my-0 lg:min-h-0 lg:items-baseline"
          >
            {title}
            {/* Netflix's "Explore all": slides in beside the title on
                hover, always present for touch and keyboard. */}
            <span className="eyebrow flex items-center gap-0.5 text-link transition-[opacity,transform] duration-250 ease-out-expo md:-translate-x-1 md:opacity-0 md:group-focus-within/row:translate-x-0 md:group-focus-within/row:opacity-100 md:group-hover/row:translate-x-0 md:group-hover/row:opacity-100">
              See all
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
          </Link>
        ) : (
          <h2 className="text-title text-foreground">{title}</h2>
        )}
      </div>

      <div className="relative">
        <button
          type="button"
          aria-label={`Scroll ${title} left`}
          onClick={() => handleScroll(-1)}
          disabled={!canScrollLeft}
          className={cn(
            "absolute left-0 top-0 z-10 flex h-full w-9 items-center justify-center bg-gradient-to-r from-background to-transparent text-foreground transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            canScrollLeft
              ? "opacity-100 md:opacity-0 md:focus-visible:opacity-100 md:group-hover/row:opacity-100"
              : "pointer-events-none opacity-0",
          )}
        >
          <ChevronLeft className="h-7 w-7" />
        </button>
        {/* py-1 keeps a still's focus ring (2px gap, 2px ring) inside the
            scroller, whose overflow would otherwise clip it top and bottom. */}
        <div
          ref={scrollerRef}
          className="browse-gutter scrollbar-none still-rail flex snap-x snap-mandatory scroll-px-[var(--gutter)] overflow-x-auto overscroll-x-contain scroll-smooth py-1"
          style={stillColumnVars(tileSize, tileStyle) as CSSProperties}
        >
          {isLoading
            ? Array.from({ length: 6 }).map((_, i) => <TitleCardSkeleton key={i} layout="tiles" />)
            : children}
        </div>
        <button
          type="button"
          aria-label={`Scroll ${title} right`}
          onClick={() => handleScroll(1)}
          disabled={!canScrollRight}
          className={cn(
            "absolute right-0 top-0 z-10 flex h-full w-9 items-center justify-center bg-gradient-to-l from-background to-transparent text-foreground transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            canScrollRight
              ? "opacity-100 md:opacity-0 md:focus-visible:opacity-100 md:group-hover/row:opacity-100"
              : "pointer-events-none opacity-0",
          )}
        >
          <ChevronRight className="h-7 w-7" />
        </button>
      </div>
    </section>
  );
}
