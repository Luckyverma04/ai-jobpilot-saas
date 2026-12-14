import type { Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { asyncHandler } from './asyncHandler.js';
import { buildSuccessResponse } from './apiResponse.js';
import { AppError } from './AppError.js';
export function endpoint(fn: (req: Request, res: Response) => Promise<unknown>, status = 200) {
  return asyncHandler(async (req, res) => {
    const data = await fn(req, res);
    res.status(status).json(buildSuccessResponse(data, req.requestId));
  });
}
export const limit = (n: number) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: n,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, _res, next) =>
      next(new AppError(429, 'RATE_LIMIT', 'Too many attempts. Try again later.')),
  });
