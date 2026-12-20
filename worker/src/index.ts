import express from 'express';
import { env } from './config/env';
import { logger } from './lib/logger';
import {
  startHeavyWorker,
  startPdfCpuWorker,
  startOcrWorker,
  startOfficeWorker,
  startBrowserWorker,
} from './queue/heavyQueue.worker';
import { closeHtmlToPdfBrowser } from './processors/htmlToPdf.processor';
import { startLightWorker } from './queue/lightQueue.worker';
import { startMaintenanceWorker } from './queue/maintenance.worker';
import {
  startLetterZipWorker,
  startAiExtractWorker,
  stopAuxWorkers,
} from './queue/auxWorkers';
import { startSignConvertWorker } from './queue/signConvert.worker';
import { startProductWorkersFromApi } from './queue/productWorkers';
import { redis } from './lib/redis';
import { createMysqlPool, db } from './lib/mysql';
import { startWorkerStorageCacheSubscriber } from './storage/s3';

logger.info('Initializing Worker Service...');

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});

let heavyWorker: any;
let pdfCpuWorker: any;
let ocrWorker: any;
let officeWorker: any;
let browserWorker: any;
let lightWorker: any;
let maintenanceWorker: any;
let letterZipWorker: any;
let aiExtractWorker: any;
let signConvertWorker: any;
let stopProductWorkers: (() => Promise<void>) | null = null;
let productWorkersHealthy = true;
let server: any;

// Spin up a minimal Express server for container/health checks
const app = express();

app.get('/health', async (req, res) => {
  let dbStatus = 'UP';
  let redisStatus = 'UP';

  try {
    await db.queryAll('SELECT 1 AS ok');
  } catch (err) {
    dbStatus = 'DOWN';
  }

  try {
    await redis.ping();
  } catch (err) {
    redisStatus = 'DOWN';
  }

  const productOk = productWorkersHealthy;
  const overallStatus =
    dbStatus === 'UP' && redisStatus === 'UP' && productOk ? 'UP' : 'DOWN';
  const statusCode = overallStatus === 'UP' ? 200 : 503;

  res.status(statusCode).json({
    status: overallStatus,
    timestamp: new Date().toISOString(),
    services: {
      database: dbStatus,
      redis: redisStatus,
      letterWorkers: productOk ? 'UP' : 'DOWN',
    },
  });
});

// Graceful Shutdown
const gracefulShutdown = async () => {
  logger.info('Shutting down Worker Service...');
  
  if (server) {
    server.close(() => {
      logger.info('HTTP server closed.');
    });
  }

  for (const [label, w] of [
    ['Heavy worker', heavyWorker],
    ['PDF CPU worker', pdfCpuWorker],
    ['OCR worker', ocrWorker],
    ['Office worker', officeWorker],
    ['Browser PDF worker', browserWorker],
    ['Light worker', lightWorker],
    ['Maintenance worker', maintenanceWorker],
  ] as const) {
    if (w) {
      await w.close();
      logger.info(`${label} closed.`);
    }
  }
  await closeHtmlToPdfBrowser().catch(() => undefined);

  await stopAuxWorkers();
  logger.info('Aux workers closed.');

  if (signConvertWorker) {
    await signConvertWorker.close();
    logger.info('Sign-convert worker closed.');
  }

  if (stopProductWorkers) {
    await stopProductWorkers();
    logger.info('Product workers (letter/sign) closed.');
  }

  // Disconnect Redis
  await redis.quit();
  logger.info('Redis connection closed.');

  // Disconnect MySQL Pool
  try {
    await db.close();
    logger.info('MySQL Pool closed.');
  } catch (err) {
    // Ignore if not initialized
  }

  process.exit(0);
};

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);

async function bootstrap() {
  try {
    // 1. Initialize MySQL connection pool
    await createMysqlPool();

    // Cross-process BYOC provider cache invalidation (API ↔ worker)
    startWorkerStorageCacheSubscriber();

    // 2. Start BullMQ workers (isolated queues so slow jobs never starve fast ones)
    heavyWorker = startHeavyWorker();
    pdfCpuWorker = startPdfCpuWorker();
    ocrWorker = startOcrWorker();
    officeWorker = startOfficeWorker();
    browserWorker = startBrowserWorker();
    lightWorker = startLightWorker();
    maintenanceWorker = await startMaintenanceWorker();
    letterZipWorker = startLetterZipWorker();
    aiExtractWorker = startAiExtractWorker();
    signConvertWorker = startSignConvertWorker();

    // Production: API sets INLINE_LETTER_SIGN_WORKERS=false and this process
    // sets RUN_PRODUCT_WORKERS=true (default true in production).
    const runProduct =
      String(process.env.RUN_PRODUCT_WORKERS || (env.NODE_ENV === 'production' ? 'true' : 'false'))
        .toLowerCase() === 'true';
    if (runProduct) {
      const product = await startProductWorkersFromApi();
      stopProductWorkers = product.stop;
      productWorkersHealthy = product.letterWorkersOk;
      if (!product.letterWorkersOk) {
        // Fail boot so PM2 shows errored instead of silently stranding letter jobs.
        logger.fatal(
          'RUN_PRODUCT_WORKERS=true but letter workers failed to start — exiting so the process is not marked healthy'
        );
        process.exit(1);
      }
      logger.info(
        { letterWorkersOk: product.letterWorkersOk, signWorkersOk: product.signWorkersOk },
        'Product workers ready on worker process'
      );
    } else {
      productWorkersHealthy = true; // not required in this mode
      logger.info('Product workers skipped (RUN_PRODUCT_WORKERS=false)');
    }

    // 3. Start health check listener
    server = app.listen(env.PORT, () => {
      logger.info(`🚀 Worker healthcheck endpoint active on port ${env.PORT}`);
    });
  } catch (err) {
    logger.error({ err }, 'Failed to start Worker service');
    process.exit(1);
  }
}

bootstrap();
