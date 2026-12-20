import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function createCimdTransport(fetcher: typeof fetch = fetch): ClientMetadataResourceFetch {
  return async (input, init) => {
    const response = await fetcher(input, { ...init, redirect: "manual" });

    if (response.redirected || REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel();
      throw new Error(`CIMD resources must not redirect (HTTP ${response.status}).`);
    }

    return response;
  };
}

export const fetchClientMetadataResource = createCimdTransport();
