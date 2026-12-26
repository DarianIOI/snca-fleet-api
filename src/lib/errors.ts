import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";

export class HttpError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class BadRequestError extends HttpError {
  constructor(message: string) {
    super(400, "BAD_REQUEST", message);
  }
}

export class UnauthorizedError extends HttpError {
  constructor(message = "Missing or invalid X-Admin-Key header") {
    super(401, "UNAUTHORIZED", message);
  }
}

export class NotFoundError extends HttpError {
  constructor(message: string) {
    super(404, "NOT_FOUND", message);
  }
}

export function errorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  if (hasZodFastifySchemaValidationErrors(error)) {
    reply.status(400).send({
      error: "VALIDATION_ERROR",
      message: "Invalid request parameters",
      details: error.validation.map((issue) => {
        const params = issue.params as { issue?: { path?: Array<string | number> } } | undefined;
        const issuePath =
          issue.instancePath ||
          (Array.isArray(params?.issue?.path) ? params.issue.path.join(".") : "");
        return {
          path: issuePath,
          message: issue.message,
        };
      }),
    });
    return;
  }

  if (error instanceof HttpError) {
    reply.status(error.statusCode).send({
      error: error.code,
      message: error.message,
    });
    return;
  }

  const fastifyErr = error as FastifyError;
  if (fastifyErr.validation) {
    reply.status(400).send({
      error: "VALIDATION_ERROR",
      message: fastifyErr.message || "Invalid request parameters",
      details: fastifyErr.validation,
    });
    return;
  }

  if (fastifyErr.statusCode === 429) {
    reply.status(429).send({
      error: "RATE_LIMIT_EXCEEDED",
      message: fastifyErr.message || "Too many requests",
    });
    return;
  }

  if (fastifyErr.statusCode === 403) {
    reply.status(403).send({
      error: "FORBIDDEN",
      message: fastifyErr.message || "Forbidden",
    });
    return;
  }

  if (fastifyErr.statusCode === 404) {
    reply.status(404).send({
      error: "NOT_FOUND",
      message: fastifyErr.message || "Not found",
    });
    return;
  }

  request.log.error({ err: error }, "Unhandled server error");
  reply.status(500).send({
    error: "INTERNAL_ERROR",
    message: "Internal server error",
  });
}
