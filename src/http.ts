export async function requestJson<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(5_000),
    redirect: 'error',
  });
  if (!response.ok) {
    // Não incluir headers, tokens ou o corpo da resposta nos logs.
    throw new Error(`API ${new URL(url).hostname}: HTTP ${response.status}`);
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new Error(`API ${new URL(url).hostname}: resposta JSON inválida`);
  }
}
