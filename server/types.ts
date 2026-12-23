export type Scenario =
  "success" | "captcha" | "auth" | "partial" | "ui_changed";
export type Entity = { id: string; name: string; aliases: string[] };
export type Mention = {
  id: string;
  entityId: string;
  name: string;
  alias: string;
  start: number;
  end: number;
  snippet: string;
  rank: number | null;
  category: string | null;
};
export type Shot = { label: string; bytes: Buffer };
export interface BrowserResult {
  text: string;
  url: string;
  observedModel: string;
  webSearch: "OFF" | "ON" | "UNKNOWN";
  screenshots: Shot[];
}
export type BrowserRunner = (args: {
  origin: string;
  expectedPort: number;
  prompt: string;
  accountId: string;
  scenario: Scenario;
  signal?: AbortSignal;
  onStage: (s: "WAITING_RESPONSE" | "CAPTURING") => void;
}) => Promise<BrowserResult>;
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
