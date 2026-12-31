export class HttpError extends Error {
  constructor(public status: number, public code: string, public detail?: Record<string, unknown>) { super(code); }
}
export const refuse = (code: string, detail?: Record<string, unknown>) => new HttpError(409, code, detail);
export const notFound = () => new HttpError(404, 'NOT_FOUND');
export const forbidden = (code = 'FORBIDDEN') => new HttpError(403, code);
