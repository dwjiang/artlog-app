import migrations from "@convex-dev/migrations/convex.config.js";
import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";
import { defineApp } from "convex/server";
import { v } from "convex/values";

const optional = v.optional(v.string());

// Optional because deploys validate declared vars and each deployment sets only some; callers own defaults.
const app = defineApp({
  env: {
    AI_GATEWAY_API_KEY: optional,
    APP_ATTEST_ALLOW_DEV: optional,
    APP_ATTEST_APP_ID: optional,
    APP_ATTEST_REQUIRED: optional,
    APP_FEATURES_OFF: optional,
    APPLE_BUNDLE_ID: optional,
    APPLE_KEY_ID: optional,
    APPLE_PRIVATE_KEY: optional,
    APPLE_TEAM_ID: optional,
    CRAWLER_CONTACT: optional,
    DAILY_TAVILY_CREDIT_CAP: optional,
    DAILY_TOKEN_FACTORY_CALL_CAP: optional,
    DEMO_BOT_JWKS: optional,
    DOCENT_MODEL: optional,
    FACT_SHEET_MODEL: optional,
    FLAG_DEMO_ACTIVITY: optional,
    FLAG_EXHIBITION_REFRESH: optional,
    FLAG_LABEL_FLOW: optional,
    FLAG_RIGHT_NOW: optional,
    GOOGLE_WEB_CLIENT_ID: optional,
    LABEL_MODEL: optional,
    MODERATION_BLOCKLIST: optional,
    MODERATION_MODEL: optional,
    NEBIUS_API_KEY: optional,
    OPENAI_API_KEY: optional,
    PINECONE_API_KEY: optional,
    PINECONE_INDEX_HOST: optional,
    R2_BUCKET: optional,
    R2_ENDPOINT: optional,
    R2_ACCESS_KEY_ID: optional,
    R2_SECRET_ACCESS_KEY: optional,
    SENTRY_DSN: optional,
    SPEECHIFY_API_KEY: optional,
    SUPPORTED_MODEL_VERSIONS: optional,
    TAVILY_API_KEY: optional,
  },
});
app.use(migrations);
app.use(rateLimiter);

export default app;
