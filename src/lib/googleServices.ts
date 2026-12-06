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

export function buildGoogleServiceUrl(baseUrl: string, email: string): string {
  const trimmed = email.trim();
  if (!trimmed) return baseUrl;
  try {
    const parsed = new URL(baseUrl);
    parsed.searchParams.set("authuser", trimmed);
    return parsed.toString();
  } catch {
    return baseUrl;
  }
}
