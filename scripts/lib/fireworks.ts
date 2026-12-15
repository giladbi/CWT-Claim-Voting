/** Minimal Fireworks chat client for the agent scripts. */

export interface ChatOptions {
  apiKey: string;
  baseUrl: string;
  model: string;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  schemaName: string;
  temperature?: number;
}

export async function chatJson(opts: ChatOptions): Promise<unknown> {
  const body = {
    model: opts.model,
    temperature: opts.temperature ?? 0.7,
    response_format: {
      type: "json_schema",
      json_schema: { name: opts.schemaName, schema: opts.schema },
    },
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ],
  };
  const res = await fetch(`${opts.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Fireworks ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = json.choices?.[0]?.message?.content;
  if (!content) throw new Error("Fireworks returned no content");
  return JSON.parse(content) as unknown;
}

export async function apiJson<T>(
  base: string,
  path: string,
  init: { method?: string; body?: unknown; key?: string } = {},
): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(init.key ? { authorization: `Bearer ${init.key}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  if (!res.ok) {
    throw new Error(`${init.method ?? "GET"} ${path} ${res.status}: ${text.slice(0, 200)}`);
  }
  return json as T;
}
