/**
 * The demo server's message for a refused request, or `fallback` when the hosting platform answered in its place, whose
 * error pages are not JSON.
 */
export async function responseError(response: Response, fallback: string): Promise<Error> {
  const body = (await response.json().catch(() => ({}))) as { message?: string };
  return new Error(body.message ?? fallback);
}
