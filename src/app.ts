import express, { Application, Request, Response, NextFunction } from 'express';
import walletRouter from './routes/wallet';
import reconciliationRouter from './routes/reconciliation';

const app: Application = express();

// Middleware
app.use(express.json());

// Routes
app.use('/api/v1/wallet', walletRouter);
app.use('/api/v1/reconciliation', reconciliationRouter);

// Base Health Check
app.get('/health', (req: Request, res: Response) => {
  res.status(200).json({ status: 'HEALTHY', timestamp: new Date() });
});

// Error handling middleware
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  console.error('Unhandled server error:', err);
  res.status(500).json({
    error: 'Internal Server Error',
    message: err.message || 'An unexpected error occurred',
  });
});

export default app;
