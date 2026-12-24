class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const badRequest = (message, details) => new HttpError(400, 'BAD_REQUEST', message, details);
const unauthorized = (message = 'Authentication required') => new HttpError(401, 'UNAUTHORIZED', message);
const forbidden = (message = 'Forbidden') => new HttpError(403, 'FORBIDDEN', message);
const notFound = (message = 'Not found') => new HttpError(404, 'NOT_FOUND', message);
const conflict = (message, details) => new HttpError(409, 'CONFLICT', message, details);
const unprocessable = (message, details) => new HttpError(422, 'UNPROCESSABLE', message, details);

module.exports = { HttpError, badRequest, unauthorized, forbidden, notFound, conflict, unprocessable };
