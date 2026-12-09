import {
  Deferred,
  MethodInfo,
  NextUnaryFn,
  RpcError,
  RpcInterceptor,
  RpcOptions,
  UnaryCall,
} from '@protobuf-ts/runtime-rpc';
import {
  TwirpFetchTransport,
  TwirpOptions,
} from '@protobuf-ts/twirp-transport';
import {
  FastJoinServerClient,
  SignalServerClient,
} from '../gen/video/sfu/signal_rpc/signal.client';
import type { Trace } from '../stats';
import type { SfuResponseWithError } from './retryable';
import type { ScopedLogger } from '../logger';
import type { LogLevel } from '@stream-io/logger';

const defaultOptions: TwirpOptions = {
  baseUrl: '',
  sendJson: true,
  timeout: 5 * 1000, // ms.
  jsonOptions: {
    ignoreUnknownFields: true,
  },
};

export const withHeaders = (
  headers: Record<string, string>,
): RpcInterceptor => {
  return {
    interceptUnary(
      next: NextUnaryFn,
      method: MethodInfo,
      input: object,
      options: RpcOptions,
    ): UnaryCall {
      options.meta = { ...options.meta, ...headers };
      return next(method, input, options);
    },
  };
};

export const TIMEOUT_SYMBOL = '@@stream-io/timeout';

export const withTimeout = (
  timeoutMs: number,
  trace?: Trace,
): RpcInterceptor => {
  const scheduleTimeout = (methodName: string) => {
    const controller = new AbortController();
    // aborts with specially crafted error that can be reliably recognized by
    // @protobuf-ts/twirp-transport and our internal retry logic.
    // https://github.com/timostamm/protobuf-ts/blob/657e64e80009e503e94f608fda423fbcbf4fb5a7/packages/twirp-transport/src/twirp-transport.ts#L102-L107
    const timeoutId = setTimeout(() => {
      trace?.(`${methodName}Timeout`, [timeoutMs]);
      const error = new Error(TIMEOUT_SYMBOL);
      error.name = 'AbortError';
      controller.abort(error);
    }, timeoutMs);
    return [controller.signal, () => clearTimeout(timeoutId)] as const;
  };

  return {
    interceptUnary(
      next: NextUnaryFn,
      method: MethodInfo,
      input: object,
      options: RpcOptions,
    ): UnaryCall {
      // respect external abort signals if provided
      if (options.abort) return next(method, input, options);

      // set up a custom abort signal for the RPC call
      const [signal, cancel] = scheduleTimeout(method.name);
      const invocation = next(method, input, { ...options, abort: signal });
      invocation.then(cancel, cancel);

      return invocation;
    },
  };
};

export const withRequestLogger = (
  logger: ScopedLogger,
  level: LogLevel = 'trace',
): RpcInterceptor => {
  return {
    interceptUnary: (
      next: NextUnaryFn,
      method: MethodInfo,
      input: object,
      options: RpcOptions,
    ): UnaryCall => {
      const invocation = next(method, input, options);
      logger[level](`Invoked SFU RPC method ${method.name}`, {
        request: invocation.request,
        headers: invocation.requestHeaders,
        response: invocation.response,
      });

      return invocation;
    },
  };
};

export const withRequestTracer = (trace: Trace): RpcInterceptor => {
  type RpcMethodName = Capitalize<keyof SignalServerClient>;
  const exclusions = new Set<RpcMethodName>(['SendStats']);
  const responseInclusions = new Set<RpcMethodName>(['SetPublisher']);

  const traceError = (name: string, input: object, err: unknown) =>
    trace(`${name}OnFailure`, [err, input]);

  return {
    interceptUnary(
      next: NextUnaryFn,
      method: MethodInfo,
      input: object,
      options: RpcOptions,
    ): UnaryCall {
      const methodName = method.name as RpcMethodName;
      if (exclusions.has(methodName)) return next(method, input, options);

      const { invocationMeta: { attempt = 0 } = {} } = options;
      const traceName =
        attempt === 0 ? methodName : `${methodName}(${attempt})`;
      trace(traceName, input);

      const unaryCall = next(method, input, options);
      unaryCall.then(
        (invocation) => {
          const response = invocation.response as SfuResponseWithError;
          if (response.error) traceError(traceName, input, response.error);
          if (responseInclusions.has(methodName)) {
            trace(`${traceName}Response`, response);
          }
        },
        (error) => traceError(methodName, input, error),
      );
      return unaryCall;
    },
  };
};

/**
 * TwirpFetchTransport variant for browser cross-origin SFU calls that uses a
 * CORS-safelisted `Content-Type: text/plain` POST with no custom headers,
 * moving `Authorization` and `X-Stream-Client` into a tiny JSON envelope
 * (`{"_a":...,"_c":...,"_b":<twirp json>}`). This eliminates browser OPTIONS
 * preflight round trips on FastJoin, SendAnswer, and UpdateSubscriptions
 * without placing bearer tokens in URLs.
 *
 * If an older SFU rejects `text/plain` with HTTP 415, it transparently falls
 * back to standard `application/json` TwirpFetchTransport for that call and
 * all subsequent calls on this transport instance.
 */
type CorsSimpleTwirpOptions = TwirpOptions & {
  useCorsSimple?: () => boolean;
};

class CorsSimpleTwirpTransport extends TwirpFetchTransport {
  private fallbackToStandard = false;
  private readonly useCorsSimple?: () => boolean;

  constructor(options: CorsSimpleTwirpOptions) {
    const { useCorsSimple, ...twirpOptions } = options;
    super(twirpOptions);
    this.useCorsSimple = useCorsSimple;
  }

  override unary<I extends object, O extends object>(
    method: MethodInfo<I, O>,
    input: I,
    options: RpcOptions,
  ): UnaryCall<I, O> {
    if (
      this.fallbackToStandard ||
      typeof window === 'undefined' ||
      (this.useCorsSimple && !this.useCorsSimple()) ||
      (options as TwirpOptions).sendJson === false
    ) {
      return super.unary(method, input, options);
    }

    const opt = options as TwirpOptions;
    const baseUrl = (opt.baseUrl ?? '').replace(/\/+$/, '');
    const pkg = method.service.typeName;
    const url = `${baseUrl}/${pkg}/${method.name}`;
    const meta = opt.meta ?? {};
    const auth =
      typeof meta.Authorization === 'string' ? meta.Authorization : '';
    const client =
      typeof meta['X-Stream-Client'] === 'string'
        ? meta['X-Stream-Client']
        : '';
    const innerJson = method.I.toJsonString(input, opt.jsonOptions);
    const body =
      auth || client
        ? `{"_a":${JSON.stringify(auth)},"_c":${JSON.stringify(client)},"_b":${innerJson}}`
        : innerJson;

    const defHeader = new Deferred<Record<string, string | string[]>>();
    const defMessage = new Deferred<O>();
    const defStatus = new Deferred<{ code: string; detail: string }>();
    const defTrailer = new Deferred<Record<string, string | string[]>>();

    const fetchInit = opt.fetchInit ?? {};
    globalThis
      .fetch(url, {
        ...fetchInit,
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body,
        signal: options.abort ?? null,
      })
      .then(
        async (res) => {
          if (res.status === 415) {
            this.fallbackToStandard = true;
            const std = super.unary(method, input, options);
            void std.status.catch(() => undefined);
            void std.trailers.catch(() => undefined);
            void std.response.catch(() => undefined);
            defHeader.resolve(await std.headers);
            return await std.response;
          }
          const headers: Record<string, string> = {};
          res.headers.forEach((v, k) => {
            headers[k] = v;
          });
          defHeader.resolve(headers);
          if (!res.ok) {
            let errMsg = `received HTTP ${res.status}`;
            let errCode = 'internal';
            try {
              const errBody = await res.json();
              if (errBody?.msg) errMsg = String(errBody.msg);
              if (errBody?.code) errCode = String(errBody.code);
            } catch {
              // ignore non-JSON error body
            }
            throw new RpcError(errMsg, errCode);
          }
          const value = await res.json();
          return method.O.fromJson(value, opt.jsonOptions);
        },
        (reason) => {
          if ((reason as { name?: string })?.name === 'AbortError') {
            const msg =
              reason instanceof Error ? reason.message : String(reason);
            throw new RpcError(msg, 'cancelled');
          }
          throw new RpcError(
            reason instanceof Error ? reason.message : String(reason),
          );
        },
      )
      .then((message) => {
        defMessage.resolve(message);
        defStatus.resolve({ code: 'OK', detail: '' });
        defTrailer.resolve({});
      })
      .catch((reason) => {
        const error =
          reason instanceof RpcError
            ? reason
            : new RpcError(
                reason instanceof Error ? reason.message : String(reason),
                'internal',
              );
        error.methodName = method.name;
        error.serviceName = method.service.typeName;
        defHeader.rejectPending(error);
        defMessage.rejectPending(error);
        defStatus.rejectPending(error);
        defTrailer.rejectPending(error);
      });

    return new UnaryCall<I, O>(
      method,
      meta,
      input,
      defHeader.promise,
      defMessage.promise,
      defStatus.promise,
      defTrailer.promise,
    );
  }
}

/**
 * Creates new SignalServerClient instance.
 *
 * @param options the twirp options.
 */
export const createSignalClient = (options?: CorsSimpleTwirpOptions) => {
  const merged = {
    ...defaultOptions,
    ...options,
  };
  const transport = options?.useCorsSimple
    ? new CorsSimpleTwirpTransport(merged)
    : new TwirpFetchTransport(merged);

  return new SignalServerClient(transport);
};

/**
 * Creates new FastJoinServerClient instance.
 *
 * @param options the twirp options.
 */
export const createFastJoinClient = (options?: TwirpOptions) => {
  const transport = new CorsSimpleTwirpTransport({
    ...defaultOptions,
    ...options,
  });

  return new FastJoinServerClient(transport);
};
