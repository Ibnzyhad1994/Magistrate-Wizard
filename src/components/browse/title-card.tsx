import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router-dom";
import { cn, toTitleCase } from "@/lib/utils";
import {
  POSTER_INK,
  POSTER_SCRIM_CLASS,
  POSTER_SCRIM_FADE_CLASS,
  TONE_HSL_VAR,
  TONE_ICON,
  TONE_LABEL,
  type TitleCardTone,
} from "@/lib/browse-tones";
import { LIST_THUMB_CLASS, type BrowseView } from "@/lib/browse-prefs";
import { useUiStore } from "@/store/ui-store";
import { statusDotClass } from "@/components/common/status-badge-variant";

interface TitleCardProps {
  title: string;
  eyebrow?: string;
  /** Case number, citation or code: takes the eyebrow slot in the identifier style. */
  identifier?: string;
  subtitle?: string;
  meta?: string[];
  /** Flag label; defaults to the title-cased `status`. */
  badge?: string;
  /** Raw record status (`active`, `draft`): colours the flag's dot from the shared status map. */
  status?: string | null;
  tone?: TitleCardTone;
  imageUrl?: string | null;
  href?: string;
  onClick?: () => void;
  className?: string;
  /** Force tiles layout even when Settings is set to List (dashboard carousels). */
  layout?: BrowseView;
  children?: ReactNode;
  dataTour?: string;
}

/**
 * Browse tile. In tile view, a 16:9 still with the words below the art on
 * the card surface (the default), or a 2:3 poster with the words on the art
 * over a scrim, as Settings' Tile style chooses; a compact row in list view.
 * Either fills the width its container gives it (`TitleGallery`,
 * `ContentRow`); view comes from Settings unless `layout` overrides.
 */
export function TitleCard({
  title,
  eyebrow,
  identifier,
  subtitle,
  meta,
  badge,
  status,
  tone = "docket",
  imageUrl,
  href,
  onClick,
  className,
  layout: layoutOverride,
  children,
  dataTour,
}: TitleCardProps) {
  const storedView = useUiStore((s) => s.browseView);
  const tileSize = useUiStore((s) => s.tileSize);
  const tileStyle = useUiStore((s) => s.tileStyle);
  const layout = layoutOverride ?? storedView;
  const Icon = TONE_ICON[tone];
  const hasPhoto = Boolean(imageUrl);
  const flagLabel = badge ?? (status ? toTitleCase(status) : undefined);
  const kicker = identifier || eyebrow;
  const kickerClass = identifier ? "identifier" : "uppercase tracking-[0.12em]";

  const toneStyle = { "--band": TONE_HSL_VAR[tone] } as CSSProperties;
  const toneArt = (
    <>
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,hsl(var(--art-glow)),transparent_55%)]" />
      <Icon
        className={cn(
          "absolute",
          layout === "list"
            ? "right-[-18%] top-[12%] h-[70%] w-[70%] rotate-[-16deg] text-foreground/15"
            : tileStyle === "posters"
              ? "right-[-6%] top-[18%] h-[46%] w-[46%] rotate-[-16deg] text-art-ink/20"
              : "right-[6%] top-[26%] h-[60%] w-auto rotate-[-16deg] text-art-ink/20",
        )}
        strokeWidth={1.25}
        aria-hidden="true"
      />
    </>
  );

  const body =
    layout === "list" ? (
      <article
        className={cn(
          "group relative flex w-full min-w-0 items-stretch overflow-hidden rounded-sm bg-foreground/[0.04] transition-colors duration-120 ease-out-expo hover-fine:hover:bg-foreground/[0.09]",
          className,
        )}
      >
        <div
          className={cn("tone-art relative shrink-0 overflow-hidden", LIST_THUMB_CLASS[tileSize])}
          style={toneStyle}
        >
          {hasPhoto ? (
            <img
              src={imageUrl!}
              alt=""
              loading="lazy"
              decoding="async"
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : (
            toneArt
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 px-3 py-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              {kicker && (
                <p
                  className={cn(
                    "truncate text-[11px] font-semibold text-foreground/70",
                    kickerClass,
                  )}
                >
                  {kicker}
                </p>
              )}
              <h3 className="line-clamp-1 text-sm font-bold leading-snug text-foreground">
                {title}
              </h3>
            </div>
            {flagLabel && <StatusFlag label={flagLabel} status={status} />}
          </div>
          {subtitle && (
            <p className="line-clamp-2 text-[12px] leading-snug text-foreground/75">{subtitle}</p>
          )}
          {meta && meta.length > 0 && (
            <p className="truncate text-[11px] text-muted-foreground">{meta.join(" · ")}</p>
          )}
          {children}
        </div>
      </article>
    ) : tileStyle === "posters" ? (
      <article
        className={cn(
          // A poster's words sit on its art, on a black scrim, so a poster is
          // cinematic in every palette: `dark` resolves its tone art (and the
          // flag chip on it) to the dark stops even on the light canvas.
          "tone-art dark relative aspect-[2/3] overflow-hidden rounded-md ring-1 ring-inset ring-transparent transition-[box-shadow] duration-120 ease-out-expo hc:ring-border",
          "hover-fine:group-hover/still:shadow-elevation-3 hover-fine:group-hover/still:ring-art-ink/40",
          className,
        )}
        style={toneStyle}
      >
        {toneArt}
        {/* A cover is an identification photo of a party: on a poster too
            it is only a small documentary inset, never the art. */}
        {hasPhoto && (
          <img
            src={imageUrl!}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute left-2 top-9 aspect-[3/4] h-[26%] w-auto rounded-sm object-cover shadow-elevation-1 ring-1 ring-art-ink/30"
          />
        )}

        <div className="absolute inset-x-2 top-2 flex flex-row-reverse flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-[9px] font-bold uppercase tracking-[0.18em] text-art-ink">
            {TONE_LABEL[tone]}
          </span>

          {flagLabel && <StatusFlag label={flagLabel} status={status} className="mr-auto" />}
        </div>

        <div className="absolute inset-x-0 bottom-0 flex flex-col">
          <div aria-hidden="true" className={cn("h-10", POSTER_SCRIM_FADE_CLASS)} />
          {/* The scrim is dark in every theme, so the words on it (and any
              child, such as a search headline) take the dark tokens. */}
          <div className={cn("dark flex flex-col gap-0.5 px-2 pb-2", POSTER_SCRIM_CLASS)}>
            {kicker && (
              <p className={cn("text-[10px] font-semibold", POSTER_INK.kicker, kickerClass)}>
                {kicker}
              </p>
            )}
            <h3
              className={cn(
                "line-clamp-3 text-[13px] font-semibold leading-snug [text-wrap:pretty]",
                POSTER_INK.title,
              )}
            >
              {title}
            </h3>
            {subtitle && (
              <p className={cn("line-clamp-3 text-[11px] leading-snug", POSTER_INK.subtitle)}>
                {subtitle}
              </p>
            )}
            {meta && meta.length > 0 && (
              <p className={cn("line-clamp-2 text-[10px] leading-snug", POSTER_INK.meta)}>
                {meta.join(" · ")}
              </p>
            )}
            {children}
          </div>
        </div>
      </article>
    ) : (
      <article
        className={cn(
          "flex h-full flex-col overflow-hidden rounded-lg border border-hairline bg-card transition-colors duration-120 ease-out-expo hc:border-border",
          "hover-fine:group-hover/still:border-surface-3 hover-fine:group-hover/still:bg-surface-2 hc:hover-fine:group-hover/still:border-border",
          className,
        )}
      >
        <div
          className={cn("tone-art relative aspect-video shrink-0 overflow-hidden")}
          style={toneStyle}
        >
          {toneArt}
          {/* A cover is an identification photo of a party: it is shown
              only as a small documentary inset, never as the still. */}
          {hasPhoto && (
            <img
              src={imageUrl!}
              alt=""
              loading="lazy"
              decoding="async"
              className="absolute bottom-2 left-2 aspect-[3/4] h-[46%] w-auto rounded-sm object-cover shadow-elevation-1 ring-1 ring-art-ink/30"
            />
          )}

          <div className="absolute inset-x-2 top-2 flex flex-row-reverse flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 truncate text-[9px] font-bold uppercase tracking-[0.18em] text-art-ink">
              {TONE_LABEL[tone]}
            </span>

            {flagLabel && <StatusFlag label={flagLabel} status={status} className="mr-auto" />}
          </div>
        </div>

        {/* 11px plus the 1px border: text sits 12px in from the still's
            edge, which the 136px floor is sized for. */}
        <div className="flex flex-col gap-0.5 px-[11px] pb-3 pt-2.5">
          {kicker && (
            <p className={cn("text-[10px] font-semibold text-muted-foreground", kickerClass)}>
              {kicker}
            </p>
          )}
          <h3 className="line-clamp-4 text-sm font-semibold leading-[1.3] text-foreground [text-wrap:pretty]">
            {title}
          </h3>
          {subtitle && (
            <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">{subtitle}</p>
          )}
          {meta && meta.length > 0 && (
            <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
              {meta.join(" · ")}
            </p>
          )}
          {children}
        </div>
      </article>
    );

  const wrapClass = cn(
    "group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
    layout === "list"
      ? "block w-full min-w-0 rounded-md"
      : cn(
          "group/still block w-full min-w-0 snap-start",
          tileStyle === "posters" ? "rounded-md" : "rounded-lg",
        ),
  );

  if (href) {
    return (
      <Link to={href} onClick={onClick} className={wrapClass} data-tour={dataTour}>
        {body}
      </Link>
    );
  }

  return (
    <button type="button" onClick={onClick} className={cn(wrapClass, "text-left")}>
      {body}
    </button>
  );
}

/**
 * An opaque chip on the card surface, so the word reads over any art in
 * every palette. The status hue rides on the dot, never on the chip: a
 * status is never the accent, and colour is never the only signal.
 */
function StatusFlag({
  label,
  status,
  className,
}: {
  label: string;
  status?: string | null;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-sm bg-card px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-foreground ring-1 ring-inset ring-border",
        status && "pl-1",
        className,
      )}
    >
      {status && (
        <span
          aria-hidden="true"
          className={cn("h-1.5 w-1.5 shrink-0 rounded-full", statusDotClass(status))}
        />
      )}
      {label}
    </span>
  );
}
