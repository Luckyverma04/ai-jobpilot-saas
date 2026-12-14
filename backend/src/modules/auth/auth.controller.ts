import {
  LoginSchema,
  SignupSchema,
  ForgotPasswordSchema,
  VerifyEmailSchema,
  ResetPasswordSchema,
} from '@jobpilot/shared';
import { AppError } from '../../utils/AppError.js';
import { actor, rotate, cookie, options, sendSession, denied } from './session.js';
import { signup, login, consume, startRecovery } from './auth.service.js';

import { endpoint } from '../../utils/endpoint.js';

export const postSignup = endpoint(
  async (req, res) => sendSession(res, await signup(req, SignupSchema.parse(req.body))),
  201,
);
export const postLogin = endpoint(async (req, res) =>
  sendSession(res, await login(req, LoginSchema.parse(req.body))),
);
export const getMe = endpoint(async (req) => actor(req));
export const postRefresh = endpoint(async (req, res) => {
  const result = await rotate(req);
  if (!result) throw denied();
  return sendSession(res, result);
});
export const postLogout = endpoint(async (req, res) => {
  res.clearCookie(cookie, options);
  try {
    await rotate(req, true);
  } catch (e) {
    if (!(e instanceof AppError && e.statusCode === 401)) throw e;
  }
  return { ok: true };
});
export const postForgotPassword = endpoint(async (req) => {
  startRecovery(ForgotPasswordSchema.parse(req.body).email);
  return { message: 'If an account exists, a reset link will be sent.' };
});
export const postResetPassword = endpoint(async (req) => {
  const { token, password } = ResetPasswordSchema.parse(req.body);
  await consume(token, password);
  return { ok: true };
});
export const postVerifyEmail = endpoint(async (req) => {
  await consume(VerifyEmailSchema.parse(req.body).token);
  return { ok: true };
});
