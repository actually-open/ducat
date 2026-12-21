/**
 * Ducat speaks Anthropic's Messages API everywhere: the assistant's tool loop, the categorizer's structured
 * output, company research. For a company that brings an OpenAI key, this stands in for the network under
 * the Anthropic SDK: it turns each Messages request into an OpenAI Chat Completions request and the answer
 * back into a Messages response, so nothing above it needs to know.
 *
 * Only what Ducat sends is translated: system text, text, image and tool blocks, tools, tool_choice, structured
 * output and effort. Prompt caching hints have no OpenAI counterpart and are dropped.
 */

const OPENAI_URL = 'https://api.openai.com/v1';

type Block = { type: string; [k: string]: any };
type AnthropicMessage = { role: 'user' | 'assistant'; content: string | Block[] };

const textOf = (content: string | Block[] | undefined): string =>
  typeof content === 'string' ? content : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');

/** A Messages request as a Chat Completions request. */
export function toChatCompletion(body: any): any {
  const messages: any[] = [];
  const system = textOf(body.system);
  if (system) messages.push({ role: 'system', content: system });
  for (const m of body.messages as AnthropicMessage[]) {
    if (typeof m.content === 'string') {
      messages.push({ role: m.role, content: m.content });
      continue;
    }
    if (m.role === 'assistant') {
      const calls = m.content.filter((b) => b.type === 'tool_use');
      messages.push({
        role: 'assistant',
        content: textOf(m.content) || null,
        ...(calls.length
          ? { tool_calls: calls.map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } })) }
          : {}),
      });
      continue;
    }
    // a tool's answer goes right after the call it answers, before anything else the person says
    for (const b of m.content.filter((b) => b.type === 'tool_result')) {
      const text = typeof b.content === 'string' ? b.content : textOf(b.content);
      messages.push({ role: 'tool', tool_call_id: b.tool_use_id, content: b.is_error ? `Error: ${text}` : text });
    }
    const text = textOf(m.content);
    const images = m.content.filter((b) => b.type === 'image' && b.source?.type === 'base64');
    const docs = m.content.filter((b) => b.type === 'document' && b.source?.type === 'base64');
    if (images.length || docs.length) {
      messages.push({ role: 'user', content: [
        { type: 'text', text },
        ...images.map((b) => ({ type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } })),
        ...docs.map((b) => ({
          type: 'file',
          file: {
            filename: typeof b.title === 'string' && b.title.trim() ? b.title.trim() : 'statement.pdf',
            file_data: `data:${b.source.media_type};base64,${b.source.data}`,
          },
        })),
      ] });
    } else if (text) messages.push({ role: 'user', content: text });
  }

  const out: any = { model: body.model, messages, max_completion_tokens: body.max_tokens };
  if (Array.isArray(body.tools) && body.tools.length) {
    out.tools = body.tools.map((t: any) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  }
  const choice = body.tool_choice;
  if (choice?.type === 'none') out.tool_choice = 'none';
  else if (choice?.type === 'any') out.tool_choice = 'required';
  else if (choice?.type === 'tool') out.tool_choice = { type: 'function', function: { name: choice.name } };
  const config = body.output_config ?? {};
  if (config.format?.type === 'json_schema') {
    out.response_format = { type: 'json_schema', json_schema: { name: 'answer', schema: config.format.schema, strict: false } };
  }
  if (config.effort) out.reasoning_effort = config.effort;
  return out;
}

const STOP: Record<string, string> = { stop: 'end_turn', tool_calls: 'tool_use', function_call: 'tool_use', length: 'max_tokens', content_filter: 'refusal' };

/** A Chat Completions answer as a Messages response. */
export function fromChatCompletion(body: any): any {
  const choice = body.choices?.[0] ?? {};
  const message = choice.message ?? {};
  const content: Block[] = [];
  if (message.refusal) content.push({ type: 'text', text: message.refusal });
  else if (message.content) content.push({ type: 'text', text: message.content });
  for (const call of message.tool_calls ?? []) {
    let input: unknown = {};
    try {
      input = JSON.parse(call.function?.arguments || '{}');
    } catch {
      // the loop answers a call whose input does not fit with an error the model can read and correct
      input = { unreadable_arguments: call.function?.arguments };
    }
    content.push({ type: 'tool_use', id: call.id, name: call.function?.name, input });
  }
  const stop = message.refusal ? 'refusal' : message.tool_calls?.length ? 'tool_use' : STOP[choice.finish_reason] ?? 'end_turn';
  return {
    id: body.id ?? 'msg_openai',
    type: 'message',
    role: 'assistant',
    model: body.model,
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: body.usage?.prompt_tokens ?? 0, output_tokens: body.usage?.completion_tokens ?? 0 },
  };
}

/** A fetch for the Anthropic SDK that answers every Messages request from OpenAI with `key`. */
export function openAIFetch(key: string, fetcher: typeof fetch = fetch): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!/\/v1\/messages(\?|$)/.test(url)) return new Response(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'Not available with OpenAI.' } }), { status: 404 });
    const request = toChatCompletion(JSON.parse(String(init?.body ?? '{}')));
    const res = await fetcher(`${OPENAI_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(request),
      signal: init?.signal ?? null,
    });
    const text = await res.text();
    let body: any = {};
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: { message: text.slice(0, 300) } };
    }
    // the status carries over, so the SDK raises the same kind of error (a rejected key, a rate limit) it would for Anthropic
    if (!res.ok) {
      return new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: body.error?.message ?? `OpenAI returned ${res.status}.` } }), {
        status: res.status,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify(fromChatCompletion(body)), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}
