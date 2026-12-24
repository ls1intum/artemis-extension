import { ApiError } from '@extension/types';

/** The error for a response that was not ok, with the reason that the server gave in its body. */
export async function toApiError(response: Response): Promise<ApiError> {
    let errorMessage = `API request failed: ${response.status}`;
    let errorDetail: string | undefined;
    let errorKey: string | undefined;
    try {
        const errorBody = await response.text();
        if (errorBody) {
            try {
                const parsed: unknown = JSON.parse(errorBody);
                // Artemis uses different fields for error messages
                if (parsed && typeof parsed === 'object') {
                    const errorObj = parsed as { message?: string; detail?: string; title?: string; error?: string; errorKey?: string };
                    errorDetail = errorObj.message || errorObj.detail || errorObj.title || errorObj.error;
                    // Kept separately: `errorDetail` above is a fallback chain over
                    // human-facing fields, so it is not safe to branch on.
                    errorKey = typeof errorObj.errorKey === 'string' ? errorObj.errorKey : undefined;
                }
            } catch {
                // Response is not JSON, use raw text if meaningful
                if (errorBody.length < 200 && !errorBody.includes('<')) {
                    errorDetail = errorBody;
                }
            }
        }
    } catch {
        // Failed to read response body, continue with generic message
    }

    if (errorDetail) {
        errorMessage = `${errorMessage}: ${errorDetail}`;
    }

    return new ApiError(errorMessage, response.status, errorDetail, errorKey);
}
