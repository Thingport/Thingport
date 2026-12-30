import type { ZodType } from "zod";
import { HttpError } from "./fileUtils";

export function parseBody<T>(schema: ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(400, result.error.issues.map((i) => i.message).join("; ") || "Invalid request body");
  }
  return result.data;
}
