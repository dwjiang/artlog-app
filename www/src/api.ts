import { responseError } from "./response-error.ts";

export const API = `${import.meta.env.BASE_URL}api`;

export async function post(path: string, body: BodyInit, fallback: string): Promise<Response> {
  const response = await fetch(`${API}/${path}`, { method: "POST", body });
  if (!response.ok) throw await responseError(response, fallback);
  return response;
}
