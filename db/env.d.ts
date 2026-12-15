declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    STABLE_BOOTSTRAP_TOKEN?: string;
    SESSION_TOKEN_PEPPER?: string;
    PASSWORD_PBKDF2_ITERATIONS?: string;
    SESSION_TTL_SECONDS?: string;
    UPSTREAM_TIMEOUT_MS?: string;
    ALLOWED_UPSTREAM_ORIGINS?: string;
    DEEPSEEK_API_KEY?: string;
    OPENAI_API_KEY?: string;
    [key: string]: unknown;
  }
}
