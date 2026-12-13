/**
 * msg 业务 HTTP 兼容出口。
 *
 * 统一请求、凭据、401/ADM00005 与 Ro 拆封由 kit `lib/http.ts` 承担；
 * 这里保留 msg 既有的 apiGet/apiPost/apiPut/apiDelete 命名和 `extra` 返回语义。
 * 所有 ID 与请求体仍按原样 JSON 发送，不做 u64 → number 转换。
 */
import { request, type ApiError, type RequestOptions } from '@/lib/http';
import type { PageQuery, PageRx } from '@/lib/api-types';

export { ApiError };
export type QueryParams = PageQuery;

async function call<T>(
  method: NonNullable<RequestOptions['method']>,
  path: string,
  options: { params?: QueryParams; body?: unknown } = {},
): Promise<T> {
  return (await request<T>(path, {
    method,
    body: options.body,
    query: options.params,
  })) as T;
}

/** GET，返回 `extra`；缺失时为 undefined（与旧客户端一致）。 */
export function apiGet<T>(path: string, params?: QueryParams): Promise<T> {
  return call<T>('GET', path, { params });
}

/** GET 列表，`extra` 缺失时返回空数组。 */
export async function apiGetList<T>(path: string, params?: QueryParams): Promise<T[]> {
  return (await call<T[]>('GET', path, { params })) ?? [];
}

/** GET 分页，`extra` 缺失时返回空页。 */
export async function apiGetPage<T>(path: string, params?: QueryParams): Promise<PageRx<T>> {
  return (
    (await call<PageRx<T>>('GET', path, { params })) ?? {
      pageNum: '1',
      total: '0',
      list: [],
    }
  );
}

/** POST，返回 `extra`。 */
export function apiPost<T>(path: string, body?: unknown): Promise<T> {
  return call<T>('POST', path, { body });
}

/** PUT，返回 `extra`；可选 query 保持旧调用方式。 */
export function apiPut<T>(path: string, body?: unknown, params?: QueryParams): Promise<T> {
  return call<T>('PUT', path, { body, params });
}

/** DELETE，返回 `extra`。 */
export function apiDelete<T>(path: string, params?: QueryParams): Promise<T> {
  return call<T>('DELETE', path, { params });
}
