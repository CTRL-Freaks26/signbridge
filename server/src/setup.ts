import type { NestExpressApplication } from "@nestjs/platform-express";

/** Largest request body: a 2,000-character text plus up to 500 short sign names. */
export const MAX_BODY = "16kb";

/** The sites that may call the route from a browser. ALLOWED_ORIGINS (comma-separated) replaces it. */
export const DEFAULT_ORIGINS = [
  "https://signteest.bricedev.online",
  "https://signbridge.bricedev.online",
  "http://localhost:5173",
];

export function allowedOrigins(): string[] {
  const fromEnv = process.env.ALLOWED_ORIGINS?.split(",").map((o) => o.trim()).filter(Boolean);
  return fromEnv?.length ? fromEnv : DEFAULT_ORIGINS;
}

/** Shared by main.ts and the tests, so both run the same limits. */
export function configure(app: NestExpressApplication): NestExpressApplication {
  // Bodies over 8 KB get a 413 before they are parsed.
  app.useBodyParser("json", { limit: MAX_BODY });
  app.enableCors({ origin: allowedOrigins(), methods: ["GET", "POST"], allowedHeaders: ["Content-Type"] });
  // Behind Dokploy's proxy: take the visitor's address from the one proxy in front, for the per-address limit.
  app.set("trust proxy", 1);
  return app;
}
