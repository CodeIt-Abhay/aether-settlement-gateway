import app from './app';
import { initializeDatabase } from './config/db';
import { initializeRedis } from './config/redis';

const PORT = process.env.PORT || 3000;

async function bootstrap() {
  console.log('\x1b[36m%s\x1b[0m', '⚡ Starting Aether Settlement Gateway Service...');

  // Initialize DB and Cache Layers with auto-fallback to mock mode
  await initializeDatabase();
  await initializeRedis();

  const server = app.listen(PORT, () => {
    console.log('\x1b[32m%s\x1b[0m', `🚀 Aether Backend Server running at http://localhost:${PORT}`);
  });

  // Handle graceful shutdowns
  const shutdown = () => {
    console.log('\nStopping server and closing connections...');
    server.close(() => {
      console.log('Server stopped.');
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((err) => {
  console.error('Critical failure during startup bootstrap:', err);
  process.exit(1);
});
