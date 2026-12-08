export type GoogleServiceKey =
  | "gmail"
  | "gemini"
  | "aistudio"
  | "notebooklm"
  | "youtube"
  | "drive"
  | "calendar"
  | "cloud"
  | "chatgpt"
  | "claude"
  | "github"
  | "x";

export interface GoogleBuiltinService {
  key: GoogleServiceKey;
  label: string;
  url: string;
  supportsAuthUser: boolean;
}

export const GOOGLE_BUILTIN_SERVICES: GoogleBuiltinService[] = [
  {
    key: "gmail",
    label: "Gmail",
    url: "https://mail.google.com/mail/u/0/#inbox",
    supportsAuthUser: true,
  },
  {
    key: "gemini",
    label: "Gemini",
    url: "https://gemini.google.com",
    supportsAuthUser: true,
  },
  {
    key: "aistudio",
    label: "AI Studio",
    url: "https://aistudio.google.com",
    supportsAuthUser: true,
  },
  {
    key: "notebooklm",
    label: "NotebookLM",
    url: "https://notebooklm.google.com",
    supportsAuthUser: true,
  },
  {
    key: "youtube",
    label: "YouTube",
    url: "https://www.youtube.com",
    supportsAuthUser: true,
  },
  {
    key: "drive",
    label: "Drive",
    url: "https://drive.google.com",
    supportsAuthUser: true,
  },
  {
    key: "calendar",
    label: "Calendar",
    url: "https://calendar.google.com",
    supportsAuthUser: true,
  },
  {
    key: "cloud",
    label: "Cloud",
    url: "https://console.cloud.google.com",
    supportsAuthUser: true,
  },
  {
    key: "chatgpt",
    label: "ChatGPT",
    url: "https://chatgpt.com",
    supportsAuthUser: false,
  },
  {
    key: "claude",
    label: "Claude",
    url: "https://claude.ai",
    supportsAuthUser: false,
  },
  {
    key: "github",
    label: "GitHub",
    url: "https://github.com",
    supportsAuthUser: false,
  },
  {
    key: "x",
    label: "X",
    url: "https://x.com",
    supportsAuthUser: false,
  },
];

export function buildGoogleServiceUrl(
  serviceOrUrl: { url: string; supportsAuthUser: boolean } | string,
  email: string,
  supportsAuthUser?: boolean
): string {
  const baseUrl =
    typeof serviceOrUrl === "string" ? serviceOrUrl : serviceOrUrl.url;
  const shouldAttachAuthUser =
    typeof serviceOrUrl === "string"
      ? (supportsAuthUser ?? true)
      : serviceOrUrl.supportsAuthUser;

  if (!shouldAttachAuthUser) {
    return baseUrl;
  }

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
