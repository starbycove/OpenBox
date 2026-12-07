import { useId } from "react";
import {
  GOOGLE_BUILTIN_SERVICES,
  buildGoogleServiceUrl,
  type GoogleBuiltinService,
  type GoogleServiceKey,
} from "@/lib/googleServices";

export {
  GOOGLE_BUILTIN_SERVICES,
  buildGoogleServiceUrl,
  type GoogleBuiltinService,
  type GoogleServiceKey,
};

/**
 * Renders crisp inline brand SVGs for built-in quick-launch services.
 */
export function GoogleServiceIcon({
  service,
  className = "h-4 w-4",
}: {
  service: GoogleServiceKey;
  className?: string;
}) {
  const uid = useId();
  const geminiGradId = `gemini-grad-${uid}`;
  const aiStudioGradId = `aistudio-grad-${uid}`;

  switch (service) {
    case "gmail":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5H7V11l5 3.75L17 11v8.5h2.5A1.5 1.5 0 0 0 21 18V7.5l-9 6.75L3 7.5Z"
            fill="#EA4335"
          />
          <path
            d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5H7V11L3 7.5Z"
            fill="#4285F4"
          />
          <path
            d="M21 7.5V18a1.5 1.5 0 0 1-1.5 1.5H17V11l4-3.5Z"
            fill="#34A853"
          />
          <path
            d="M17 11V6.6l2.2-1.65A1.5 1.5 0 0 1 21.6 6.15L21 7.5 17 11Z"
            fill="#FBBC04"
          />
          <path
            d="M7 11V6.6L4.8 4.95A1.5 1.5 0 0 0 2.4 6.15L3 7.5 7 11Z"
            fill="#C5221F"
          />
          <path
            d="M7 6.6 12 10.35 17 6.6V11l-5 3.75L7 11V6.6Z"
            fill="#EA4335"
          />
        </svg>
      );

    case "drive":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path d="M8.5 3.5h7l6.2 10.8h-7L8.5 3.5Z" fill="#FFBA00" />
          <path d="M8.5 3.5 2.3 14.3l3.5 6.1 6.2-10.8-3.5-6.1Z" fill="#00AC47" />
          <path d="M5.8 20.4h12.4l3.5-6.1H9.3l-3.5 6.1Z" fill="#0066DA" />
          <path d="M18.2 20.4 21.7 14.3h-7l-2.7 6.1h6.2Z" fill="#EA4335" />
        </svg>
      );

    case "calendar":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <rect x="4" y="4" width="16" height="16" rx="2.5" fill="#FFFFFF" />
          <path
            d="M6.5 4h11A2.5 2.5 0 0 1 20 6.5V8H4V6.5A2.5 2.5 0 0 1 6.5 4Z"
            fill="#4285F4"
          />
          <path
            d="M4 8h4v8H4V8Z"
            fill="#4285F4"
            opacity="0.14"
          />
          <path d="M16.5 20H20v-3.5L16.5 20Z" fill="#EA4335" />
          <path d="M16.5 20H8v-2.5h8.5V20Z" fill="#34A853" />
          <path d="M17.5 16.5V8H20v8.5h-2.5Z" fill="#FBBC04" />
          <path
            d="M4 16v1.5A2.5 2.5 0 0 0 6.5 20H8v-2.5H6.5A1.5 1.5 0 0 1 5 16H4Z"
            fill="#1967D2"
          />
          <path d="M4 8h2.5v8H4V8Z" fill="#4285F4" />
          <text
            x="12"
            y="15.3"
            textAnchor="middle"
            fontSize="7.4"
            fontWeight="700"
            fontFamily="system-ui, -apple-system, sans-serif"
            fill="#1967D2"
          >
            31
          </text>
        </svg>
      );

    case "gemini":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient
              id={geminiGradId}
              x1="3"
              y1="3"
              x2="21"
              y2="21"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#4285F4" />
              <stop offset="52%" stopColor="#9B72CB" />
              <stop offset="100%" stopColor="#D96570" />
            </linearGradient>
          </defs>
          <path
            d="M12 2.5c.6 5.2 4.3 8.9 9.5 9.5-5.2.6-8.9 4.3-9.5 9.5-.6-5.2-4.3-8.9-9.5-9.5 5.2-.6 8.9-4.3 9.5-9.5Z"
            fill={`url(#${geminiGradId})`}
          />
        </svg>
      );

    case "aistudio":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient
              id={aiStudioGradId}
              x1="2"
              y1="3"
              x2="22"
              y2="21"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#2563EB" />
              <stop offset="100%" stopColor="#06B6D4" />
            </linearGradient>
          </defs>
          <rect
            x="2.5"
            y="3.5"
            width="19"
            height="17"
            rx="4.5"
            fill={`url(#${aiStudioGradId})`}
          />
          <path
            d="M8.1 9.5 5.4 12l2.7 2.5M15.9 9.5 18.6 12l-2.7 2.5"
            stroke="#FFFFFF"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M12 9.1c.2 1.5 1.25 2.55 2.75 2.75-1.5.2-2.55 1.25-2.75 2.75-.2-1.5-1.25-2.55-2.75-2.75 1.5-.2 2.55-1.25 2.75-2.75Z"
            fill="#FFFFFF"
          />
        </svg>
      );

    case "cloud":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M16.95 10.05A5.3 5.3 0 0 0 7.1 8.85l2.05 1.2a2.9 2.9 0 0 1 5.45.3l2.35-.3Z"
            fill="#EA4335"
          />
          <path
            d="M16.95 10.05l-2.35.3a2.6 2.6 0 0 1 1.75 4.45H14.4v2.45h1.95a4.2 4.2 0 0 0 .6-7.2Z"
            fill="#4285F4"
          />
          <path d="M8.15 14.8h6.25v2.45H8.15V14.8Z" fill="#34A853" />
          <path
            d="M7.1 8.85l2.05 1.2a2.9 2.9 0 0 0-.15 3.7 1.85 1.85 0 0 0-.85 1.05v2.45a4.2 4.2 0 0 1-1.05-8.4Z"
            fill="#FBBC04"
          />
        </svg>
      );

    case "notebooklm":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2.5 17.2a9.5 9.5 0 0 1 19 0"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M5.2 17.2a6.1 6.1 0 0 1 12.2 0"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M7.9 17.2a2.7 2.7 0 0 1 5.4 0"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );

    case "youtube":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M21.58 7.19a2.5 2.5 0 0 0-1.76-1.77C18.25 5 12 5 12 5s-6.25 0-7.82.42A2.5 2.5 0 0 0 2.42 7.19 26.2 26.2 0 0 0 2 12a26.2 26.2 0 0 0 .42 4.81 2.5 2.5 0 0 0 1.76 1.77C5.75 19 12 19 12 19s6.25 0 7.82-.42a2.5 2.5 0 0 0 1.76-1.77A26.2 26.2 0 0 0 22 12a26.2 26.2 0 0 0-.42-4.81Z"
            fill="#FF0000"
          />
          <path d="M10 15.15 15.45 12 10 8.85v6.3Z" fill="#FFFFFF" />
        </svg>
      );

    case "chatgpt":
      return (
        <svg
          viewBox="-1 -1 26 26"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            fill="currentColor"
            d="M22.28 9.82a5.98 5.98 0 0 0-.51-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.2 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.08Zm-9.02 12.61a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5Zm-9.66-4.13a4.47 4.47 0 0 1-.54-3.01l.14.09 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06l-4.84 2.79a4.5 4.5 0 0 1-6.13-1.65ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86-5.84-3.37 2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.68a.79.79 0 0 0-.4-.68Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86 6.29 11.7a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.8.8 0 0 0-.39.68l-.01 6.72Zm1.1-2.36 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5v-3Z"
          />
        </svg>
      );

    case "claude":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M12 12L21.45 13.67M12 12L18.43 17.4M12 12L15.25 20.93M12 12L10.52 20.37M12 12L5.83 19.35M12 12L4.11 14.87M12 12L2.55 10.33M12 12L5.57 6.6M12 12L8.75 3.07M12 12L13.48 3.63M12 12L18.17 4.65M12 12L19.89 9.13"
            stroke="#D97757"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <circle cx="12" cy="12" r="2.4" fill="#D97757" />
        </svg>
      );

    case "github":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2C6.48 2 2 6.59 2 12.25c0 4.53 2.87 8.37 6.84 9.73.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.37-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.22 10.22 0 0 0 22 12.25C22 6.59 17.52 2 12 2Z"
          />
        </svg>
      );

    case "x":
      return (
        <svg
          viewBox="0 0 24 24"
          className={className}
          fill="none"
          aria-hidden="true"
        >
          <path
            fill="currentColor"
            d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z"
          />
        </svg>
      );
  }
}
