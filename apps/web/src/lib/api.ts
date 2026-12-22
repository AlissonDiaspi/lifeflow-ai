'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public requestId?: string,
  ) {
    super(message);
  }
}
const errors: Record<string, string> = {
  GMAIL_RECONNECT_REQUIRED: 'Em Integrações, clique em Conectar Gmail e autorize a mesma conta novamente.',
  PRIVATE_AI_POLICY_REQUIRED:
    'A IA para dados privados está indisponível na modalidade gratuita do Gemini.',
  GEMINI_DAILY_BUDGET_EXHAUSTED: 'A cota diária de IA foi atingida. Tente após a reposição.',
  GEMINI_CIRCUIT_OPEN: 'O Gemini está temporariamente indisponível. Aguarde antes de tentar.',
  CALENDAR_PERMISSION_REQUIRED: 'Reconecte o Calendar para conceder as permissões necessárias.',
  CALENDAR_API_DISABLED: 'Ative a Google Calendar API no projeto conectado.',
};
export async function responseError(response: Response): Promise<ApiError> {
  let data: { message?: unknown; code?: string; errorCode?: string; requestId?: string } = {};
  try {
    data = await response.json();
  } catch {
    /* Non-JSON upstream errors stay generic. */
  }
  const code = data.code ?? data.errorCode;
  const message =
    code && errors[code]
      ? errors[code]
      : response.status === 401
        ? 'Sua sessão expirou. Entre novamente.'
        : response.status === 429
          ? 'Muitas solicitações. Aguarde um minuto antes de continuar.'
          : response.status === 409
            ? 'Este item mudou ou a operação está em andamento. Atualize antes de continuar.'
            : response.status === 404
              ? 'Este item não está disponível.'
              : response.status >= 500
                ? 'O serviço está indisponível. Consulte o estado antes de repetir uma ação.'
                : typeof data.message === 'string' &&
                    /^[\p{L}\p{N}\s.,:;!?()/-]{1,240}$/u.test(data.message)
                  ? data.message
                  : 'Não foi possível concluir. Verifique os campos.';
  return new ApiError(
    message,
    response.status,
    code,
    data.requestId ?? response.headers.get('x-request-id') ?? undefined,
  );
}
export async function api<T>(
  path: string,
  options: { method?: string; data?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const form = options.data instanceof FormData;
  const response = await fetch('/api/backend/' + path, {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: options.signal,
    headers:
      options.data !== undefined && !form ? { 'Content-Type': 'application/json' } : undefined,
    body:
      options.data === undefined
        ? undefined
        : form
          ? (options.data as FormData)
          : JSON.stringify(options.data),
  });
  if (!response.ok) throw await responseError(response);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
export function useResource<T>(path: string | null) {
  return useQuery({
    queryKey: ['resource', path],
    queryFn: ({ signal }) => api<T>(path!, { signal }),
    enabled: !!path,
    staleTime: 60000,
    retry: false,
  });
}
export function useWrite<T = Record<string, unknown>>(prefixes: string[] = []) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (args: { path: string; method?: string; data?: unknown; success?: string }) =>
      api<T>(args.path, { method: args.method ?? 'POST', data: args.data }),
    onSuccess: (_data, args) => {
      if (args.success) toast.success(args.success);
      void cache.invalidateQueries({
        predicate: (q) =>
          q.queryKey[0] === 'resource' &&
          prefixes.some((p) => typeof q.queryKey[1] === 'string' && q.queryKey[1].startsWith(p)),
      });
    },
    onError: (error: Error) => {
      toast.error(error.message);
    },
    retry: false,
  });
}
export const query = (values: Record<string, string | number | undefined>) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(values))
    if (v !== undefined && v !== '') params.set(k, String(v));
  return params.size ? '?' + params.toString() : '';
};
export const formatBytes = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
export const dateLabel = (value?: string | null, time = false) =>
  value && !Number.isNaN(new Date(value).getTime())
    ? new Intl.DateTimeFormat('pt-BR', {
        day: '2-digit',
        month: 'short',
        ...(time ? { hour: '2-digit', minute: '2-digit' } : {}),
      }).format(new Date(value))
    : 'Sem data';
export function localInput(value?: string | null) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export const toInstant = (value: FormDataEntryValue | null) =>
  typeof value === 'string' && value ? new Date(value).toISOString() : null;
