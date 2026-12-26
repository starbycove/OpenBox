import { useState } from "react";
import { GoogleServiceIcon } from "@/components/GoogleServiceIcons";
import { BRAND_ICONS } from "@/lib/brandIcons";
import { isBuiltinIconKey, quickSiteFaviconUrl, quickSiteHost } from "@/lib/quickSites";
import { cn } from "@/lib/utils";

/**
 * Icon for a quick-launch site: the built-in brand SVG when one is chosen,
 * otherwise the site's favicon, falling back to its first letter.
 */
export function QuickSiteIcon({
  site,
  className = "h-4 w-4",
}: {
  site: { url: string; label: string; icon: string | null };
  className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (isBuiltinIconKey(site.icon)) {
    return <GoogleServiceIcon service={site.icon} className={className} />;
  }

  const brand = site.icon ? BRAND_ICONS[site.icon] : undefined;
  if (brand) {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
        <path d={brand.path} fillRule="evenodd" fill={brand.color ?? "currentColor"} />
      </svg>
    );
  }

  const src = quickSiteFaviconUrl(site.url);
  if (src && failedSrc !== src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        draggable={false}
        className={cn(className, "rounded-[3px] object-contain")}
        onError={() => setFailedSrc(src)}
      />
    );
  }

  const letter = (site.label || quickSiteHost(site.url) || "?").trim().charAt(0).toUpperCase();
  return (
    <span
      aria-hidden="true"
      className={cn(
        className,
        "inline-flex items-center justify-center rounded-[4px] bg-primary/15 text-[0.7em] font-semibold leading-none text-primary"
      )}
      style={{ fontSize: "10px" }}
    >
      {letter}
    </span>
  );
}
