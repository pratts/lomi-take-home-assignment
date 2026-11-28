/** Any non-2xx answer (or a network failure, status 0) from the API. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }
  get isNotFound(): boolean {
    return this.status === 404;
  }
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
  get isServerError(): boolean {
    return this.status === 0 || this.status >= 500;
  }
}

export async function toApiError(res: Response): Promise<ApiError> {
  let message = res.statusText || `Request failed (${res.status})`;
  try {
    const body = (await res.json()) as { message?: string | string[]; issues?: Array<{ message?: string; path?: Array<string | number> }> };
    if (Array.isArray(body.message)) message = body.message.join(", ");
    else if (typeof body.message === "string" && body.message !== "Validation failed") message = body.message;
    else if (body.issues?.length) message = body.issues.map((i) => `${i.path?.join(".") || "request"}: ${i.message}`).join("; ");
  } catch {
    /* body was not JSON; keep the status text */
  }
  return new ApiError(res.status, message);
}
