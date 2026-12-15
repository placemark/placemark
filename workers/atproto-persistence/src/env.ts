export interface Env {
  SESSION_KV: KVNamespace;
  OAUTH_STATE_KV: KVNamespace;
  OAUTH_SIGNING_KEY: string;
  COOKIE_SECRET: string;
  /**
   * Comma-separated frontend origins allowed to drive this worker; see
   * ./allowed_origins.ts. Optional because nothing guarantees a deployer set
   * it -- when missing, every origin check fails closed.
   */
  ALLOWED_ORIGINS?: string;
}
