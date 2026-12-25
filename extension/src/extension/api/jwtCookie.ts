import { CONFIG } from '@extension/utils';

/**
 * The `jwt=<token>` cookie that a response sets, or undefined if it sets none or removes it.
 */
export function jwtCookieOf(response: Response): string | undefined {
    const match = response.headers.get('set-cookie')?.match(new RegExp(`${CONFIG.AUTH_COOKIE_NAME}=([^;]+)`));
    return match ? `${CONFIG.AUTH_COOKIE_NAME}=${match[1]}` : undefined;
}
