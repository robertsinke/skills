import { startApp } from './app.js';
import { CatalogError } from './catalog.js';
import { loadConfig } from './config.js';
import { dropPrivileges } from './dropPrivileges.js';

async function main(): Promise<void> {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (exc) {
    console.error(`FATAL: ${(exc as Error).message}`);
    process.exit(1);
  }
  dropPrivileges(cfg);
  try {
    const app = await startApp(cfg, (m) => console.error(m));
    console.error(`skills-mcp-ts listening on ${cfg.host}:${app.port}/mcp (${app.library.catalog.served.length} skills)`);
    const stop = (): void => { void app.close().finally(() => process.exit(0)); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  } catch (exc) {
    console.error(`FATAL: ${exc instanceof CatalogError ? exc.message : ((exc as Error).stack ?? String(exc))}`);
    process.exit(1);
  }
}
void main();
