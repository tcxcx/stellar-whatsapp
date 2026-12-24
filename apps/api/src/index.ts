import { createApiApp } from './app';

const app = createApiApp();

export { app, createApiApp };
export type { ApiAppType, ApiWorkerEnv, CreateApiAppDeps, ServiceBindingFetcher } from './app';
export default app;
