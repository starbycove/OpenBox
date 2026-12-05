import { useId } from "react";

export type GoogleServiceKey =
  | "gmail"
  | "drive"
  | "calendar"
  | "gemini"
  | "aistudio"
  | "cloud";

export interface GoogleBuiltinService {
  key: GoogleServiceKey;
  label: string;
  url: string;
}

export const GOOGLE_BUILTIN_SERVICES: GoogleBuiltinService[] = [
  { key: "gmail", label: "Gmail", url: "https://mail.google.com/mail/u/0/#inbox" },
  { key: "drive", label: "Drive", url: "https://drive.google.com" },
  { key: "calendar", label: "Calendar", url: "https://calendar.google.com" },
  { key: "gemini", label: "Gemini", url: "https://gemini.google.com" },
  { key: "aistudio", label: "AI Studio", url: "https://aistudio.google.com" },
  { key: "cloud", label: "Cloud", url: "https://console.cloud.google.com" },
];

/**
 * Renders crisp inline brand SVGs for built-in Google services.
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
  }
}
