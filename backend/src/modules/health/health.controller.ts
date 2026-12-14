import type { Request, Response } from 'express';
import { buildSuccessResponse } from '../../utils/apiResponse.js';
import { checkSystemHealth } from './health.service.js';

export async function getHealth(req: Request, res: Response): Promise<void> {
  const { httpStatus, payload } = await checkSystemHealth();
  res.status(httpStatus).json(buildSuccessResponse(payload, req.requestId));
}
