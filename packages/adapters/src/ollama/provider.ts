import { ModelErrorCode } from '@ts-code-agent/core';
import {
  ModelError,
  type ModelProvider,
  type ModelRequest,
  type ModelEvent,
  type ModelResult,
  type ModelToolCall,
  EMessageRole,
  EModelEventType,
} from '@ts-code-agent/core';
import { mapResponse } from './mapper.js';
import { parseNdjson } from './stream-parser.js';

export interface OllamaOptions {
  baseUrl: string;
  timeoutMs: number;
  fetch?: typeof fetch;
}

const MAX_TOOL_CALL_PARSE_RETRIES = 2;
const TOOL_CALL_PARSE_ERROR_PATTERN = /error parsing tool call/iu;

function isToolCallParseError(error: unknown): error is ModelError {
  return (
    error instanceof ModelError &&
    error.code === ModelErrorCode.PROTOCOL &&
    TOOL_CALL_PARSE_ERROR_PATTERN.test(error.message)
  );
}

function appendToolParseCorrection(
  request: ModelRequest,
  reason: string,
): ModelRequest {
  return {
    ...request,
    messages: [
      ...request.messages,
      {
        role: EMessageRole.USER,
        content: `Your previous tool call failed JSON parsing (${reason.slice(0, 160)}). Retry the tool call using strictly valid JSON arguments with no trailing characters or extra braces.`,
      },
    ],
  };
}

export class OllamaProvider implements ModelProvider {
  readonly capabilities = { structuredOutput: true };
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: OllamaOptions) {
    this.fetcher = options.fetch ?? fetch;
  }

  private scope(request: ModelRequest) {
    const controller = new AbortController();
    let timedOut = false;
    const cancel = () => controller.abort();
    request.signal?.addEventListener('abort', cancel, { once: true });
    if (request.signal?.aborted) {
      cancel();
    }

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.options.timeoutMs);

    return {
      signal: controller.signal,
      error: (cause: unknown): Error => {
        if (request.signal?.aborted) {
          return new ModelError(ModelErrorCode.CANCELLED, '请求已取消。', {
            cause,
          });
        }
        if (timedOut) {
          return new ModelError(ModelErrorCode.TIMEOUT, '模型请求超时。', {
            cause,
          });
        }
        if (cause instanceof ModelError) {
          return cause;
        }
        return new ModelError(
          ModelErrorCode.NETWORK,
          '无法连接或读取 Ollama 服务。',
          {
            cause,
          },
        );
      },
      close: () => {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', cancel);
        controller.abort();
      },
    };
  }

  private async send(
    request: ModelRequest,
    stream: boolean,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const response = await this.fetcher(
      `${this.options.baseUrl.replace(/\/$/, '')}/api/chat`,
      {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: request.model,
          messages: request.messages.map((message) => {
            if (message.role === EMessageRole.TOOL) {
              return {
                role: message.role,
                tool_name: message.name,
                content: message.evidence
                  ? JSON.stringify({
                      evidence: message.evidence,
                      result: message.content,
                    })
                  : message.content,
              };
            }

            if (message.role === EMessageRole.ASSISTANT) {
              return {
                role: message.role,
                content: message.content,
                ...(message.toolCalls
                  ? {
                      tool_calls: message.toolCalls.map((toolCall) => ({
                        function: {
                          name: toolCall.name,
                          arguments: toolCall.arguments,
                        },
                      })),
                    }
                  : {}),
              };
            }

            return {
              role: message.role,
              content: message.content,
            };
          }),
          stream,
          think: request.think ?? false,
          ...(request.jsonSchema ? { format: request.jsonSchema } : {}),
          options: { num_ctx: request.contextLength ?? 8192 },
          ...(request.tools?.length
            ? {
                tools: request.tools.map((tool) => ({
                  type: 'function',
                  function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                  },
                })),
              }
            : {}),
        }),
      },
    );

    if (!response.ok) {
      await response.body?.cancel();
      throw new ModelError(
        ModelErrorCode.HTTP,
        `Ollama HTTP ${response.status}；请检查服务及模型。`,
      );
    }
    return response;
  }

  async generate(request: ModelRequest): Promise<ModelResult> {
    const scope = this.scope(request);
    try {
      let currentRequest = request;
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await this.send(currentRequest, false, scope.signal);
          // Read separately so transport failures remain distinguishable from bad JSON.
          const text = await response.text();
          let raw: unknown;
          try {
            raw = JSON.parse(text);
          } catch (cause) {
            throw new ModelError(
              ModelErrorCode.PROTOCOL,
              'Ollama 响应不是合法 JSON。',
              {
                cause,
              },
            );
          }
          const result = mapResponse(raw);

          if (!result.done) {
            throw new ModelError(
              ModelErrorCode.PROTOCOL,
              '非流式响应没有结束标记。',
            );
          }
          return {
            text: result.text,
            usage: result.usage,
            ...(result.finishReason
              ? { finishReason: result.finishReason }
              : {}),
            ...(result.toolCalls ? { toolCalls: result.toolCalls } : {}),
          };
        } catch (cause) {
          if (
            request.tools?.length &&
            attempt < MAX_TOOL_CALL_PARSE_RETRIES &&
            isToolCallParseError(cause) &&
            !scope.signal.aborted
          ) {
            currentRequest = appendToolParseCorrection(request, cause.message);
            continue;
          }
          throw cause;
        }
      }
    } catch (cause) {
      throw scope.error(cause);
    } finally {
      scope.close();
    }
  }

  async *stream(request: ModelRequest): AsyncGenerator<ModelEvent> {
    const scope = this.scope(request);
    try {
      let currentRequest = request;
      for (let attempt = 0; ; attempt++) {
        let emittedText = false;
        try {
          const response = await this.send(currentRequest, true, scope.signal);
          if (!response.body) {
            throw new ModelError(
              ModelErrorCode.PROTOCOL,
              'Ollama 返回空响应流。',
            );
          }
          let text = '';
          const toolCalls: ModelToolCall[] = [];
          for await (const raw of parseNdjson(response.body)) {
            scope.signal.throwIfAborted();
            const item = mapResponse(raw);

            if (item.toolCalls?.length) {
              if (!request.tools?.length) {
                throw new ModelError(
                  ModelErrorCode.UNSUPPORTED,
                  '未声明工具的流式请求收到意外工具调用。',
                );
              }
              // Ollama 原生协议提供参数对象；每个块中的调用按到达顺序累积。
              // 不拼接参数字符串，也不按工具名或内容去重。
              toolCalls.push(...item.toolCalls);
            }

            if (item.text) {
              emittedText = true;
              text += item.text;
              yield { type: EModelEventType.TEXT_DELTA, text: item.text };
            }

            // yield 会暂停生成器；消费方处理文字期间也可能取消或超时。
            scope.signal.throwIfAborted();

            if (item.done) {
              yield {
                type: EModelEventType.DONE,
                result: {
                  text,
                  usage: item.usage,
                  ...(item.finishReason === undefined
                    ? {}
                    : { finishReason: item.finishReason }),
                  ...(toolCalls.length ? { toolCalls } : {}),
                },
              };
              return;
            }
          }
          throw new ModelError(
            ModelErrorCode.PROTOCOL,
            '响应流提前结束，缺少结束标记。',
          );
        } catch (cause) {
          if (
            !emittedText &&
            request.tools?.length &&
            attempt < MAX_TOOL_CALL_PARSE_RETRIES &&
            isToolCallParseError(cause) &&
            !scope.signal.aborted
          ) {
            currentRequest = appendToolParseCorrection(request, cause.message);
            continue;
          }
          throw cause;
        }
      }
    } catch (cause) {
      throw scope.error(cause);
    } finally {
      scope.close();
    }
  }
}
