import type { ApiErrorPayload, BackendStreamEvent, QwenMessage, ServerDocumentResponse } from '@/types/chat';

const MAX_STREAM_RETRY_COUNT = 3;
const BASE_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 4_000;

class StreamApiError extends Error {
  code?: string;
  details?: string;
  status?: number;

  constructor(message: string, details?: string, code?: string, status?: number) {
    super(details ? `${message}\n${details}` : message);
    this.name = 'StreamApiError';
    this.code = code;
    this.details = details;
    this.status = status;
  }
}

function formatApiError(payload: Partial<ApiErrorPayload>, fallback: string) {
  const message = payload.error || fallback;
  return payload.details ? `${message}\n${payload.details}` : message;
}

function parseSseChunk(chunk: string) {
  const lines = chunk.split('\n').map((line) => line.trim()).filter(Boolean);
  const event = lines.find((line) => line.startsWith('event:'))?.slice(6).trim() || 'message';
  const data = lines.find((line) => line.startsWith('data:'))?.slice(5).trim() || '{}';
  return { event, data };
}

function safeParseJson(data: string) {
  try {
    return JSON.parse(data);
  } catch {
    return {};
  }
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}

function isRetryableStreamError(error: unknown) {
  if (isAbortError(error)) {
    return false;
  }

  if (error instanceof StreamApiError) {
    if (error.status && (error.status === 408 || error.status === 429 || error.status >= 500)) {
      return true;
    }

    return ['NETWORK_UNREACHABLE', 'RATE_LIMITED', 'QWEN_HTTP_ERROR', 'UNKNOWN_ERROR'].includes(error.code || '');
  }

  return error instanceof TypeError;
}

async function waitForRetry(attemptIndex: number, signal?: AbortSignal) {
  const delay = Math.min(BASE_RETRY_DELAY_MS * 2 ** attemptIndex, MAX_RETRY_DELAY_MS);

  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(resolve, delay);

    signal?.addEventListener(
      'abort',
      () => {
        window.clearTimeout(timer);
        reject(new DOMException('请求已取消', 'AbortError'));
      },
      { once: true }
    );
  });
}

async function runStreamAgentChatOnce(
  messages: QwenMessage[],
  onEvent: (event: BackendStreamEvent) => void,
  signal?: AbortSignal,
  onStreamEvent?: () => void
) {
  const response = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ messages }),
    signal
  });

  if (!response.ok || !response.body) {
    let payload: Partial<ApiErrorPayload> = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    const text = payload.error || (await response.text().catch(() => ''));
    throw new StreamApiError(text || `请求失败：${response.status}`, payload.details, payload.code, response.status);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    if (signal?.aborted) {
      await reader.cancel();
      break;
    }

    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const segments = buffer.split('\n\n');
    buffer = segments.pop() ?? '';

    for (const segment of segments) {
      const { event, data } = parseSseChunk(segment);
      const payload = safeParseJson(data);

      if (event === 'error') {
        throw new StreamApiError(payload.message || '请求失败', payload.details, payload.code);
      }

      onStreamEvent?.();

      if (event === 'token') {
        onEvent({ type: 'token', token: payload.token });
      }

      if (event === 'tool') {
        onEvent({
          type: 'tool',
          tool: {
            id: payload.id,
            name: payload.name,
            args: payload.args || {},
            status: payload.status,
            result:
              typeof payload.result === 'string'
                ? payload.result
                : payload.result
                  ? JSON.stringify(payload.result, null, 2)
                  : undefined
          }
        });
      }

      if (event === 'citations') {
        onEvent({ type: 'citations', citations: payload.citations || [] });
      }

      if (event === 'done') {
        onEvent({ type: 'done', citations: payload.citations || [], tools: payload.tools || [] });
      }
    }
  }
}

export async function streamAgentChat(
  messages: QwenMessage[],
  onEvent: (event: BackendStreamEvent) => void,
  signal?: AbortSignal
) {
  let retryCount = 0;

  while (retryCount < MAX_STREAM_RETRY_COUNT) {
    let hasStreamEvent = false;

    try {
      await runStreamAgentChatOnce(messages, onEvent, signal, () => {
        hasStreamEvent = true;
      });
      return;
    } catch (error) {
      if (signal?.aborted || hasStreamEvent || !isRetryableStreamError(error) || retryCount === MAX_STREAM_RETRY_COUNT - 1) {
        throw error;
      }

      await waitForRetry(retryCount, signal);
      retryCount += 1;
    }
  }
}

export async function fetchKnowledgeDocuments(): Promise<ServerDocumentResponse[]> {
  const response = await fetch('/api/knowledge');
  const data = await response.json();

  if (!response.ok) {
    throw new Error(formatApiError(data, '加载知识库失败'));
  }

  return data.documents || [];
}

export async function uploadKnowledgeDocuments(files: FileList | File[]): Promise<ServerDocumentResponse[]> {
  const formData = new FormData();
  Array.from(files).forEach((file) => formData.append('files', file));

  const response = await fetch('/api/knowledge/upload', {
    method: 'POST',
    body: formData
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(formatApiError(data, '上传失败'));
  }

  return data.documents || [];
}

export async function deleteKnowledgeDocument(id: string) {
  const response = await fetch(`/api/knowledge/${id}`, { method: 'DELETE' });
  if (!response.ok) {
    let data: Partial<ApiErrorPayload> = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    throw new Error(formatApiError(data, '删除失败'));
  }
}

export async function clearKnowledgeDocuments() {
  const response = await fetch('/api/knowledge', { method: 'DELETE' });
  if (!response.ok) {
    let data: Partial<ApiErrorPayload> = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    throw new Error(formatApiError(data, '清空失败'));
  }
}
