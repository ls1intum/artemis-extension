import * as assert from 'assert';
import * as sinon from 'sinon';

import { ArtemisApiService } from '@extension/api/artemisApi';
import type { ProblemStatementRenderRequest } from '@extension/domain/problemStatementRendering';
import { AuthManager } from '@extension/services/auth/authManager';
import { ApiError, MalformedResponseError } from '@extension/types';
import { CONFIG } from '@extension/utils';
import { MockExtensionContext } from '@test/unit/mocks/vscodeMocks';

const originalFetch = global.fetch;
let mockFetch: any;

class TestableArtemisApiService extends ArtemisApiService {
    protected getServerUrl(): string {
        return 'https://artemis.example.com';
    }
}

suite('Artemis API Service Test Suite', () => {
    let apiService: TestableArtemisApiService;
    let authManager: AuthManager;
    let context: MockExtensionContext;

    setup(() => {
        context = new MockExtensionContext();
        authManager = new AuthManager(context);

        authManager.getAuthHeaders = async () => ({ 'Authorization': 'Bearer test-token' });
        // makeRequest() reads getAuthContext(), not getAuthHeaders(); the revision is read live so
        // tests that store or clear real credentials still get a revision that matches the AuthManager's.
        authManager.getAuthContext = async () => ({
            headers: { 'Authorization': 'Bearer test-token' },
            revision: authManager.currentCredentialRevision(),
        });

        apiService = new TestableArtemisApiService(authManager);

        mockFetch = async (_url: string, _options: any) => {
            return {
                ok: true,
                status: 200,
                json: async () => ({}),
                text: async () => '',
            };
        };
        global.fetch = mockFetch;
    });

    teardown(() => {
        global.fetch = originalFetch;
    });

    test('should get current user', async () => {
        const mockUser = { id: 1, login: 'test' };
        global.fetch = async (url: any, options: any) => {
            assert.strictEqual(url, 'https://artemis.example.com/api/core/public/account');
            assert.strictEqual(options.headers['Authorization'], 'Bearer test-token');
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify(mockUser),
            } as any;
        };

        const user = await apiService.getCurrentUser();
        assert.ok(user);
        assert.strictEqual(user.id, 1);
        assert.strictEqual(user.login, 'test');
    });

    test('treats a 200 account response with an empty body as unauthenticated (401)', async () => {
        // /api/core/public/account is public: an unauthenticated request gets a 200
        // with an empty body rather than a 401. getCurrentUser must surface this as a
        // 401 so startup credential validation clears the stale token.
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => '',
        } as any);

        try {
            await apiService.getCurrentUser();
            assert.fail('Should have thrown error');
        } catch (error: unknown) {
            assert.ok(error instanceof ApiError);
            assert.strictEqual((error as ApiError).status, 401);
        }
    });

    test('treats a 200 account response with a whitespace-only body as unauthenticated (401)', async () => {
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => '   \n',
        } as any);

        try {
            await apiService.getCurrentUser();
            assert.fail('Should have thrown error');
        } catch (error: unknown) {
            assert.ok(error instanceof ApiError);
            assert.strictEqual((error as ApiError).status, 401);
        }
    });

    test('should handle 401 error', async () => {
        global.fetch = async () => ({
            ok: false,
            status: 401,
            statusText: 'Unauthorized'
        } as any);

        try {
            await apiService.getCurrentUser();
            assert.fail('Should have thrown error');
        } catch (error: unknown) {
            assert.ok(error instanceof ApiError);
            assert.strictEqual(error.status, 401);
            assert.ok(error.message.includes('Authentication failed'));
        }
    });

    test('a 401 from a request that read an older credential spares the newer one', async () => {
        await authManager.storeArtemisCredentials('jwt=old', true);
        let release!: () => void;
        global.fetch = (async () => {
            await new Promise<void>(resolve => { release = resolve; });
            return { ok: false, status: 401, text: async () => '' } as any;
        }) as any;

        const pending = apiService.getCurrentUser();
        await Promise.resolve();
        // The user signs in again while the stale request is still in flight.
        await authManager.storeArtemisCredentials('jwt=new', true);
        release();

        await assert.rejects(() => pending);
        assert.strictEqual(await context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN), 'jwt=new',
            'an old request being told its token is dead says nothing about the token the user has now');
    });

    suite('a 401 on an authenticated request means the session ended', () => {
        const unauthorized = (url = '') => (async () => ({ ok: false, status: 401, url, text: async () => '' })) as any;

        test('clears the credential and fires the handler once, however many requests fail', async () => {
            await authManager.storeArtemisCredentials('jwt=dead', true);
            let fired = 0;
            apiService.onAuthExpired = () => { fired++; };
            global.fetch = unauthorized();

            await Promise.all([apiService.getCurrentUser(), apiService.getCurrentUser(), apiService.getCurrentUser()]
                .map(request => assert.rejects(request, (err: unknown) => err instanceof ApiError && err.status === 401)));

            assert.strictEqual(fired, 1, 'concurrent 401s must not stack prompts');
            assert.strictEqual(await context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN), undefined);
        });

        test('fires again after the guard is reset by a new sign-in', async () => {
            let fired = 0;
            apiService.onAuthExpired = () => { fired++; };
            global.fetch = unauthorized();

            await assert.rejects(() => apiService.getCurrentUser());
            apiService.resetAuthExpiredGuard();
            await assert.rejects(() => apiService.getCurrentUser());

            assert.strictEqual(fired, 2);
        });

        test('does nothing for a request that carried no credential', async () => {
            await authManager.storeArtemisCredentials('jwt=keep', true);
            authManager.getAuthContext = async () => ({ headers: {}, revision: authManager.currentCredentialRevision() });
            let fired = 0;
            apiService.onAuthExpired = () => { fired++; };
            global.fetch = unauthorized();

            await assert.rejects(() => apiService.getProfileInfo(), (err: unknown) => err instanceof ApiError && err.status === 401);

            assert.strictEqual(fired, 0, 'a user who never signed in has no session to lose');
            assert.strictEqual(await context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN), 'jwt=keep');
        });

        test('does nothing when the 401 comes from another host after a redirect', async () => {
            await authManager.storeArtemisCredentials('jwt=keep', true);
            let fired = 0;
            apiService.onAuthExpired = () => { fired++; };
            global.fetch = unauthorized('https://elsewhere.example.org/login');

            await assert.rejects(() => apiService.getCurrentUser(), (err: unknown) => err instanceof ApiError && err.status === 401);

            assert.strictEqual(fired, 0);
            assert.strictEqual(await context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN), 'jwt=keep');
        });

        test('does nothing for a 403', async () => {
            await authManager.storeArtemisCredentials('jwt=keep', true);
            let fired = 0;
            apiService.onAuthExpired = () => { fired++; };
            global.fetch = (async () => ({ ok: false, status: 403, text: async () => '' })) as any;

            await assert.rejects(() => apiService.getCurrentUser(), (err: unknown) => err instanceof ApiError && err.status === 403);

            assert.strictEqual(fired, 0);
            assert.strictEqual(await context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN), 'jwt=keep');
        });

        test('handleSessionEnded spares a credential that replaced the one reported', async () => {
            await authManager.storeArtemisCredentials('jwt=old', true);
            const staleRevision = authManager.currentCredentialRevision();
            await authManager.storeArtemisCredentials('jwt=new', true);
            let fired = 0;
            apiService.onAuthExpired = () => { fired++; };

            assert.strictEqual(await apiService.handleSessionEnded(staleRevision), false);

            assert.strictEqual(fired, 0);
            assert.strictEqual(await context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN), 'jwt=new');
        });

        test('a login endpoint answering 401 leaves the stored session alone', async () => {
            await authManager.storeArtemisCredentials('jwt=keep', true);
            let fired = 0;
            apiService.onAuthExpired = () => { fired++; };
            global.fetch = unauthorized();

            await assert.rejects(() => apiService.getCurrentUserWithToken('jwt=candidate'));

            assert.strictEqual(fired, 0);
            assert.strictEqual(await context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN), 'jwt=keep');
        });
    });

    suite('a token that the server renewed', () => {
        let signedIn: AuthManager;
        let api: TestableArtemisApiService;
        const secret = () => context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN);

        setup(async () => {
            // The real getAuthContext(), unlike the bearer stub of the outer suite.
            signedIn = new AuthManager(context);
            api = new TestableArtemisApiService(signedIn);
            await signedIn.storeArtemisCredentials('jwt=old', true);
        });

        function answerWith(setCookie: string, { status = 200, url = '' } = {}): void {
            global.fetch = (async () => {
                const response = new Response('{"id":1,"login":"test"}', { status, headers: { 'Set-Cookie': setCookie } });
                Object.defineProperty(response, 'url', { value: url });
                return response;
            }) as any;
        }

        test('is remembered and used from the next request on', async () => {
            answerWith('jwt=renewed; Path=/; Secure; HttpOnly; Max-Age=604800; SameSite=Lax');

            await api.getCurrentUser();

            assert.strictEqual(await secret(), 'jwt=renewed');
            assert.deepStrictEqual(await signedIn.getAuthHeaders(), { 'Cookie': 'jwt=renewed' });
        });

        test('is kept even if the request itself fails', async () => {
            answerWith('jwt=renewed; Path=/', { status: 404 });

            await assert.rejects(() => api.getCurrentUser(), (err: unknown) => err instanceof ApiError && err.status === 404);

            assert.strictEqual(await secret(), 'jwt=renewed');
        });

        test('is ignored when another host answered after a redirect', async () => {
            answerWith('jwt=foreign; Path=/', { url: 'https://elsewhere.example.org/login' });

            await api.getCurrentUser();

            assert.strictEqual(await secret(), 'jwt=old');
        });

        test('is not mistaken for a cookie that the server removes', async () => {
            answerWith('jwt=; Path=/; Max-Age=0');

            await api.getCurrentUser();

            assert.strictEqual(await secret(), 'jwt=old');
        });
    });

    test('should handle generic API error', async () => {
        global.fetch = async () => ({
            ok: false,
            status: 500,
            statusText: 'Internal Server Error'
        } as any);

        try {
            await apiService.getCurrentUser();
            assert.fail('Should have thrown error');
        } catch (error: unknown) {
            assert.ok(error instanceof ApiError);
            assert.strictEqual(error.status, 500);
            assert.ok(error.message.includes('API request failed'));
        }
    });

    test("keeps Artemis' machine-readable errorKey on the ApiError", async () => {
        // Artemis' problem response. `title` is prose for people and may be
        // reworded any time; `errorKey` is the contract that code may branch on.
        global.fetch = async () => ({
            ok: false,
            status: 403,
            statusText: 'Forbidden',
            text: async () => JSON.stringify({
                title: 'Iris is disabled for course 42',
                status: 403,
                errorKey: 'iris.course_disabled',
                message: 'error.iris.course_disabled',
            }),
        } as any);

        try {
            await apiService.getCurrentUser();
            assert.fail('Should have thrown error');
        } catch (error: unknown) {
            assert.ok(error instanceof ApiError);
            assert.strictEqual(error.status, 403);
            assert.strictEqual(
                (error as { errorKey?: string }).errorKey,
                'iris.course_disabled',
                'the discriminator must survive the parse, not just the prose',
            );
        }
    });

    test('should get exercise details', async () => {
        const exerciseId = 123;
        global.fetch = async (url: any) => {
            // The backend always includes studentParticipations with submissions
            // and results, and the endpoint accepts no query parameters.
            assert.ok(url.includes(`/api/exercise/exercises/${exerciseId}/details`));
            return {
                ok: true,
                status: 200,
                json: async () => ({ exercise: { id: exerciseId } }),
            } as any;
        };

        await apiService.getExerciseDetails(exerciseId);
    });

    test('should get archived courses', async () => {
        const mockCourses = [{ id: 2, title: 'Archived Course' }];
        global.fetch = async (url: any) => {
            assert.ok(url.includes('/api/course/courses/for-archive'));
            return {
                ok: true,
                status: 200,
                json: async () => mockCourses,
            } as any;
        };

        const courses = await apiService.getArchivedCourses();
        assert.deepStrictEqual(courses, mockCourses);
    });

    test('should get courses for dashboard', async () => {
        const mockDashboard = { courses: [] };
        global.fetch = async (url: any) => {
            assert.ok(url.includes('/api/course/courses/for-dashboard'));
            return {
                ok: true,
                status: 200,
                json: async () => mockDashboard,
            } as any;
        };

        const dashboard = await apiService.getCoursesForDashboard();
        assert.deepStrictEqual(dashboard, mockDashboard);
    });

    test('getCurrentUserWithToken checks a candidate without installing it', async () => {
        const mockUser = { id: 7, login: 'candidate' };
        await authManager.storeArtemisCredentials('jwt=existing-session', true);
        authManager.getAuthHeaders = async () => ({ 'Cookie': 'jwt=existing-session' });

        global.fetch = async (url: any, options: any) => {
            assert.strictEqual(url, 'https://artemis.example.com/api/core/public/account');
            assert.strictEqual(options.headers['Cookie'], 'jwt=candidate-token');
            return { ok: true, status: 200, text: async () => JSON.stringify(mockUser) } as any;
        };

        const user = await apiService.getCurrentUserWithToken('jwt=candidate-token');

        assert.strictEqual(user.login, 'candidate');
        assert.deepStrictEqual(await authManager.getAuthHeaders(), { 'Cookie': 'jwt=existing-session' },
            'checking a candidate must not replace the stored session');
    });

    test('getCurrentUserWithToken rejects an empty body as unauthenticated', async () => {
        global.fetch = async () => ({ ok: true, status: 200, text: async () => '' } as any);

        await assert.rejects(
            () => apiService.getCurrentUserWithToken('jwt=bad'),
            (err: unknown) => err instanceof ApiError && err.status === 401,
        );
    });

    test('getCurrentUserWithToken maps a non-OK response to ApiError and keeps the session', async () => {
        await authManager.storeArtemisCredentials('jwt=existing-session', true);

        for (const status of [401, 500]) {
            global.fetch = async () => ({ ok: false, status, text: async () => 'nope' } as any);

            await assert.rejects(
                () => apiService.getCurrentUserWithToken('jwt=candidate'),
                (err: unknown) => err instanceof ApiError && err.status === status,
            );
        }

        assert.strictEqual(await context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN), 'jwt=existing-session',
            'a rejected candidate must never clear the stored credential');
    });

    test('should fetch login options for a given username', async () => {
        const username = 'testuser';
        const mockOptions = { loginMethod: 'OIDC', idpName: 'TUM Login' };

        global.fetch = async (url: any) => {
            assert.ok(url.includes(`/api/core/public/login-options?usernameOrEmail=${username}`));
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify(mockOptions),
            } as any;
        };

        const result = await apiService.getLoginOptions(username);
        assert.strictEqual(result.loginMethod, 'OIDC');
        assert.strictEqual(result.idpName, 'TUM Login');
    });

    test('should throw ApiError 500 if getLoginOptions returns empty body', async () => {
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => '',
        } as any);

        await assert.rejects(
            () => apiService.getLoginOptions('testuser'),
            (err: unknown) => err instanceof ApiError && err.status === 500,
        );
    });

    test('should get the exercises of one course for the overview', async () => {
        const courseId = 1;
        global.fetch = async (url: any) => {
            assert.ok(url.includes(`/api/course/courses/${courseId}/exercises-for-overview`));
            return {
                ok: true,
                status: 200,
                json: async () => ({ exercises: [{ id: 10, title: 'Exercise 10', type: 'programming' }] }),
            } as any;
        };

        const exercises = await apiService.getCourseExercisesForOverview(courseId);
        assert.strictEqual(exercises.length, 1);
        assert.strictEqual(exercises[0].id, 10);
    });

    test('should get build logs', async () => {
        const participationId = 1;
        const mockLogs = [{ id: 1, time: '2023-01-01', log: 'Build started' }];
        global.fetch = async (url: any) => {
            assert.ok(url.includes(`/api/programming/participations/${participationId}/buildlogs`));
            return {
                ok: true,
                status: 200,
                json: async () => mockLogs,
            } as any;
        };

        const logs = await apiService.getBuildLogs(participationId);
        assert.strictEqual(logs.length, 1);
        assert.ok(logs[0]);
        assert.strictEqual(logs[0].time, '2023-01-01');
        assert.strictEqual(logs[0].log, 'Build started');
    });

    test('getResultDetails requests the result details of one participation', async () => {
        let requested = '';
        global.fetch = async (url: any, options: any) => {
            requested = String(url);
            assert.ok(!options?.method || options.method === 'GET');
            return { ok: true, status: 200, json: async () => [{ id: 1, text: 'x' }] } as any;
        };

        const feedbacks = await apiService.getResultDetails(7, 9);

        assert.ok(requested.endsWith('/api/assessment/participations/7/results/9/details'), requested);
        assert.strictEqual(feedbacks.length, 1);
    });

    test('requestAiFeedback sends a PUT to the request-feedback endpoint', async () => {
        let requested = '';
        let method = '';
        global.fetch = async (url: any, options: any) => {
            requested = String(url);
            method = options?.method;
            return { ok: true, status: 200, json: async () => ({}) } as any;
        };

        await apiService.requestAiFeedback(3, 7);

        assert.ok(requested.endsWith('/api/exercise/exercises/3/participations/7/request-feedback'), requested);
        assert.strictEqual(method, 'PUT');
    });

    test('requestAiFeedback keeps the errorKey of a rejected request', async () => {
        global.fetch = async () => ({
            ok: false,
            status: 400,
            statusText: 'Bad Request',
            text: async () => JSON.stringify({ errorKey: 'maxAthenaResultsReached', message: 'Limit reached' }),
        } as any);

        await assert.rejects(
            () => apiService.requestAiFeedback(3, 7),
            (error: unknown) => error instanceof ApiError
                && error.status === 400
                && error.errorKey === 'maxAthenaResultsReached',
        );
    });

    test('getLongFeedback returns the plain text body', async () => {
        let requested = '';
        global.fetch = async (url: any, options: any) => {
            requested = String(url);
            assert.ok(!options?.method || options.method === 'GET');
            return { ok: true, status: 200, text: async () => 'the long text' } as any;
        };

        const text = await apiService.getLongFeedback(5);

        assert.ok(requested.endsWith('/api/assessment/feedbacks/5/long-feedback'), requested);
        assert.strictEqual(text, 'the long text');
    });

    test('should get build logs for specific result', async () => {
        const participationId = 1;
        const resultId = 5;
        global.fetch = async (url: any) => {
            assert.ok(url.includes(`resultId=${resultId}`));
            return {
                ok: true,
                status: 200,
                json: async () => [],
            } as any;
        };

        await apiService.getBuildLogs(participationId, resultId);
    });

    test('should get VCS access token', async () => {
        const participationId = 1;
        const mockToken = 'vcs-token';
        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes('/api/account/student-git-token?participationId=1'));
            assert.strictEqual(options.method, 'GET');
            return {
                ok: true,
                status: 200,
                text: async () => mockToken,
            } as any;
        };

        const token = await apiService.getVcsAccessToken(participationId);
        assert.strictEqual(token, mockToken);
    });

    test('should create VCS access token', async () => {
        const participationId = 1;
        const mockToken = 'new-vcs-token';
        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes('/api/account/student-git-token?participationId=1'));
            assert.strictEqual(options.method, 'PUT');
            return {
                ok: true,
                status: 200,
                text: async () => mockToken,
            } as any;
        };

        const token = await apiService.createVcsAccessToken(participationId);
        assert.strictEqual(token, mockToken);
    });

    suite('git token endpoints of a server from before the rename', () => {
        /** Answers the current endpoints with 404, as a server without them does. */
        function legacyServer(answer: (url: string, options: any) => any): string[] {
            const urls: string[] = [];
            global.fetch = async (url: any, options: any) => {
                urls.push(String(url));
                if (/student-git-token|git-tokens/.test(String(url)) && !String(url).includes('vcs-access')) {
                    return { ok: false, status: 404, statusText: 'Not Found', text: async () => '' } as any;
                }
                return answer(String(url), options);
            };
            return urls;
        }

        test('reads and creates the token on the legacy path', async () => {
            const urls = legacyServer((_url, options) => ({ ok: true, status: 200, text: async () => `${options.method}-token` }));

            assert.strictEqual(await apiService.getVcsAccessToken(4), 'GET-token');
            assert.strictEqual(await apiService.createVcsAccessToken(4), 'PUT-token');
            assert.deepStrictEqual(urls.map((u) => u.replace(/^https?:\/\/[^/]+/, '')), [
                '/api/account/student-git-token?participationId=4',
                '/api/account/participation-vcs-access-token?participationId=4',
                '/api/account/student-git-token?participationId=4',
                '/api/account/participation-vcs-access-token?participationId=4',
            ]);
        });

        test('lists legacy tokens with their kind and revokes with the legacy type', async () => {
            const urls = legacyServer(() => ({
                ok: true,
                status: 200,
                json: async () => [
                    { id: 1, tokenType: 'PARTICIPATION', exerciseId: 3, repositoryUri: 'https://a/git/x.git' },
                    { id: 2, tokenType: 'REPOSITORY', exerciseId: 3 },
                    { id: 3, tokenType: 'UNKNOWN' },
                ],
                text: async () => '',
            }));

            const tokens = await apiService.listVcsAccessTokens();
            await apiService.revokeVcsAccessToken(1, 'student');

            assert.deepStrictEqual(tokens, [
                { id: 1, kind: 'student', exerciseId: 3, repositoryUri: 'https://a/git/x.git' },
                { id: 2, kind: 'staff', exerciseId: 3, repositoryUri: undefined },
            ]);
            assert.ok(urls[1].endsWith('/api/programming/vcs-access-tokens'));
            assert.ok(urls[3].endsWith('/api/programming/vcs-access-tokens/1?tokenType=PARTICIPATION'));
        });
    });

    test('lists current git tokens with their kind and revokes with the current type', async () => {
        const urls: string[] = [];
        global.fetch = async (url: any) => {
            urls.push(String(url));
            return {
                ok: true,
                status: url.includes('/git-tokens/') ? 204 : 200,
                json: async () => [
                    { id: 1, tokenType: 'STUDENT', exerciseId: 3, repositoryUri: 'https://a/git/x.git' },
                    { id: 2, tokenType: 'STAFF', exerciseId: 3, repositoryUri: 'https://a/git/y.git' },
                ],
            } as any;
        };

        const tokens = await apiService.listVcsAccessTokens();
        await apiService.revokeVcsAccessToken(2, 'staff');

        assert.deepStrictEqual(tokens.map((t) => [t.id, t.kind]), [[1, 'student'], [2, 'staff']]);
        assert.deepStrictEqual(urls.length, 2);
        assert.ok(urls[0].endsWith('/api/programming/git-tokens'));
        assert.ok(urls[1].endsWith('/api/programming/git-tokens/2?tokenType=STAFF'));
    });

    test('does not try the legacy path after an error other than 404', async () => {
        let calls = 0;
        global.fetch = async () => {
            calls++;
            return { ok: false, status: 500, statusText: 'Server Error', text: async () => '' } as any;
        };

        await assert.rejects(apiService.getVcsAccessToken(4));
        assert.strictEqual(calls, 1);
    });

    suite('rendering a problem statement with QUERY or POST', () => {
        const request = { markdown: '# Task' } as ProblemStatementRenderRequest;
        const rendered = { html: '<p>Task</p>', contentHash: 'abc', rendererVersion: '1' };
        const ok = { ok: true, status: 200, json: async () => rendered };
        const failed = (status: number) => ({ ok: false, status, statusText: '', text: async () => '' });

        /** Answers each method as given and records the methods in the order of the calls. */
        function serverAnswering(answers: { QUERY: any; POST: any }): string[] {
            const methods: string[] = [];
            global.fetch = async (url: any, options: any) => {
                assert.ok(String(url).endsWith('/api/exercise/problem-statement/render'));
                assert.strictEqual(options.body, JSON.stringify(request));
                methods.push(options.method);
                return answers[options.method as 'QUERY' | 'POST'];
            };
            return methods;
        }

        test('sends only QUERY to a current server', async () => {
            const methods = serverAnswering({ QUERY: ok, POST: failed(500) });

            assert.deepStrictEqual(await apiService.renderProblemStatement(request), rendered);
            await apiService.renderProblemStatement(request);

            assert.deepStrictEqual(methods, ['QUERY', 'QUERY']);
        });

        // 400 is what the firewall of an older Artemis server answers.
        for (const status of [400, 405, 501]) {
            test(`falls back to POST after ${status} and then sends only POST`, async () => {
                const methods = serverAnswering({ QUERY: failed(status), POST: ok });

                assert.deepStrictEqual(await apiService.renderProblemStatement(request), rendered);
                await apiService.renderProblemStatement(request);

                assert.deepStrictEqual(methods, ['QUERY', 'POST', 'POST']);
            });
        }

        test('remembers the result per server', async () => {
            const methods = serverAnswering({ QUERY: failed(400), POST: ok });
            const serverUrl = sinon.stub(apiService as any, 'getServerUrl').returns('https://old.example.com');
            await apiService.renderProblemStatement(request);

            serverUrl.returns('https://other.example.com');
            await apiService.renderProblemStatement(request);
            serverUrl.returns('https://old.example.com');
            await apiService.renderProblemStatement(request);

            assert.deepStrictEqual(methods, ['QUERY', 'POST', 'QUERY', 'POST', 'POST']);
        });

        test('does not take a server for an old one when POST fails as well', async () => {
            serverAnswering({ QUERY: failed(400), POST: failed(400) });
            await assert.rejects(() => apiService.renderProblemStatement(request), (err: unknown) => err instanceof ApiError && err.status === 400);

            const methods = serverAnswering({ QUERY: ok, POST: failed(500) });
            await apiService.renderProblemStatement(request);

            assert.deepStrictEqual(methods, ['QUERY']);
        });

        test('does not repeat the call with POST after another error', async () => {
            for (const status of [401, 403, 404, 429, 500]) {
                const methods = serverAnswering({ QUERY: failed(status), POST: ok });

                await assert.rejects(() => apiService.renderProblemStatement(request), (err: unknown) => err instanceof ApiError && err.status === status);

                assert.deepStrictEqual(methods, ['QUERY'], `status ${status}`);
            }
        });
    });

    test('should start exercise participation', async () => {
        const exerciseId = 1;
        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes(`/api/exercise/exercises/${exerciseId}/participations`));
            assert.strictEqual(options.method, 'POST');
            return {
                ok: true,
                status: 200,
                json: async () => ({ id: 100, type: 'student' }),
            } as any;
        };

        const participation = await apiService.startExerciseParticipation(exerciseId);
        assert.ok(participation);
        assert.strictEqual(participation.id, 100);
    });

    test('should start practice participation', async () => {
        const exerciseId = 1;
        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes(`/api/exercise/exercises/${exerciseId}/participations/practice`));
            assert.strictEqual(options.method, 'POST');
            return {
                ok: true,
                status: 200,
                json: async () => ({ id: 101, type: 'student' }),
            } as any;
        };

        const participation = await apiService.startPracticeParticipation(exerciseId);
        assert.ok(participation);
        assert.strictEqual(participation.id, 101);
    });

    test('should authenticate user', async () => {
        const mockToken = 'jwt-token';
        const mockCookie = 'jwt=jwt-token; Path=/; Secure; HttpOnly';

        global.fetch = async (url: any, options: any) => {
            // The path comes from CONFIG.API.ENDPOINTS.AUTHENTICATE, so only the
            // substring is pinned here.
            assert.ok(url.includes('authenticate'));
            assert.strictEqual(options.method, 'POST');
            const body = JSON.parse(options.body);
            assert.strictEqual(body.username, 'user');
            assert.strictEqual(body.password, 'pass');

            return {
                ok: true,
                status: 200,
                headers: {
                    get: (name: string) => name === 'set-cookie' ? mockCookie : null
                },
                json: async () => ({ access_token: mockToken }),
            } as any;
        };

        const result = await apiService.authenticate('user', 'pass');
        assert.ok(result);
        assert.strictEqual(result.success, true);
        assert.strictEqual(result.token, mockCookie.split(';')[0],
            'the candidate is handed back for the caller to validate and commit');
        assert.strictEqual(await context.secrets.get(CONFIG.SECRET_KEYS.ARTEMIS_TOKEN), undefined,
            'authenticate must not commit a credential it has not had checked');
    });

    test('an aborted signal cancels the authenticate request', async () => {
        const controller = new AbortController();
        let callCount = 0;
        global.fetch = ((_url: any, init: any) => {
            callCount++;
            const signal: AbortSignal | undefined = init?.signal;
            return new Promise((_resolve, reject) => {
                signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
            });
        }) as any;

        const pending = apiService.authenticate('student', 'secret', true, controller.signal);
        controller.abort();

        await assert.rejects(() => pending, /Aborted/);
        assert.strictEqual(callCount, 1);
    });

    test('a timeout does not abort the caller signal', async () => {
        // The caller's controller distinguishes a user cancel from the 30s backstop. If the timeout
        // aborted it too, a timed-out login would be silently swallowed as if the user had cancelled.
        const controller = new AbortController();
        global.fetch = ((_url: any, init: any) => {
            const signal: AbortSignal | undefined = init?.signal;
            return new Promise((_resolve, reject) => {
                signal?.addEventListener('abort', () => reject(signal.reason as Error));
            });
        }) as any;

        const clock = sinon.useFakeTimers();
        try {
            const pending = apiService.authenticate('student', 'secret', true, controller.signal);
            pending.catch(() => { /* asserted below; only here to avoid an unhandled-rejection warning */ });
            await clock.tickAsync(CONFIG.API.REQUEST_TIMEOUT_MS + 1000);

            await assert.rejects(() => pending);
            assert.strictEqual(controller.signal.aborted, false);
        } finally {
            clock.restore();
        }
    });

    /**
     * `authenticate()` maps a failed login to a message the student reads, and it
     * does so with its OWN error-body parser: the field priority here is
     * `title || message || detail || error`, where `makeRequest()` uses
     * `message || detail || title || error`. Both orders are reachable with the
     * same body, so the two parsers cannot be folded into one without changing
     * what a login failure says. Pinned per branch, because none of this was
     * covered and every branch is a sentence a user sees.
     */
    suite('authenticate error mapping', () => {
        const respondWith = (status: number, body: string, statusText?: string, contentType?: string): void => {
            global.fetch = (async () => ({
                ok: false,
                status,
                statusText,
                // A real Response always has headers. This double did not, which is
                // why reading a content type off it broke every test in this suite.
                headers: {
                    get: (name: string) => (
                        name.toLowerCase() === 'content-type' ? (contentType ?? null) : null
                    ),
                },
                text: async () => body,
            })) as any;
        };

        const messageOf = async (): Promise<string> => {
            try {
                await apiService.authenticate('user', 'pass');
            } catch (error) {
                return (error as Error).message;
            }
            throw new Error('authenticate resolved where a rejection was expected');
        };

        test('an HTML error page does not become the error message', async () => {
            // A wrong server URL answers 404 with a whole HTML document. Appending
            // that to the message put a web page into a one-line error banner.
            const html = '<!DOCTYPE html><html><body><h1>404 Not Found</h1></body></html>';
            respondWith(404, html, 'Not Found', 'text/html; charset=utf-8');

            const message = await messageOf();
            assert.ok(!/DOCTYPE|<html/i.test(message), `HTML leaked into the message: ${message}`);
            assert.strictEqual(message, '404 Not Found');
        });

        test('an HTML error page is caught whatever the case of its content type', async () => {
            // A server writing TEXT/HTML is unusual and entirely legal. Matching
            // case-sensitively let the whole document through.
            respondWith(404, '<!DOCTYPE html><html><body>nope</body></html>', 'Not Found', 'TEXT/HTML');

            assert.strictEqual(await messageOf(), '404 Not Found');
        });

        test('an xhtml error page is caught too', async () => {
            respondWith(404, '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"/>', 'Not Found', 'application/xhtml+xml');

            assert.strictEqual(await messageOf(), '404 Not Found');
        });

        test('a JSON field that is not a string does not become the message', async () => {
            // `{"title": {...}}` used to reach the user as "[object Object]".
            respondWith(500, JSON.stringify({ title: { length: 201 } }), 'Server Error', 'application/json');

            const message = await messageOf();
            assert.ok(!/object Object/.test(message), message);
        });

        test('an HTML body with no content type at all is still caught', async () => {
            // A server that declares nothing still sends what it sends.
            respondWith(500, '<!DOCTYPE html><html><body>gateway error</body></html>', 'Server Error');

            const message = await messageOf();
            assert.ok(!/DOCTYPE|<html/i.test(message), `HTML leaked into the message: ${message}`);
        });

        test('an undeclared plain-text body starting with a bracket is not mistaken for HTML', async () => {
            // The sniff is narrow on purpose: a doctype or an <html> tag, nothing else.
            respondWith(500, '<login denied by policy>', 'Server Error');

            assert.strictEqual(await messageOf(), '500 Server Error - <login denied by policy>');
        });

        test('a non-string field does not shadow a usable one behind it', async () => {
            // Picking the first truthy field and type-checking afterwards threw away
            // this `message` and fell back to the raw JSON body.
            respondWith(500, JSON.stringify({ title: {}, message: 'the real reason' }), 'Server Error', 'application/json');

            assert.strictEqual(await messageOf(), '500 Server Error - the real reason');
        });

        test('a plain-text error still reaches the message, even one starting with a bracket', async () => {
            // The declared content type decides, not a leading "<". The bracket
            // heuristic this replaced would have eaten this message, and every
            // XML error body with it.
            respondWith(500, '<login denied by policy>', 'Server Error', 'text/plain');

            assert.strictEqual(await messageOf(), '500 Server Error - <login denied by policy>');
        });

        test('400/401 throw the server message verbatim', async () => {
            respondWith(401, JSON.stringify({ title: 'Bad credentials' }));
            assert.strictEqual(await messageOf(), 'Bad credentials');

            respondWith(400, JSON.stringify({ title: 'Captcha required' }));
            assert.strictEqual(await messageOf(), 'Captcha required');
        });

        test('400/401 fall back to the generic wording on an empty body', async () => {
            // Nothing to show the student, and the raw status would tell them
            // nothing either.
            respondWith(401, '');
            assert.strictEqual(await messageOf(), 'Invalid username or password.');
        });

        test('400/401 hide the bean-validation message behind the generic wording', async () => {
            // Artemis answers a malformed login body with a Spring validation
            // string. It names request fields, not anything the student did, so
            // it is deliberately replaced rather than shown.
            respondWith(400, JSON.stringify({ title: 'Method argument not valid' }));
            assert.strictEqual(await messageOf(), 'Invalid username or password.');

            respondWith(400, 'Validation failed: METHOD ARGUMENT NOT VALID for object');
            assert.strictEqual(await messageOf(), 'Invalid username or password.');
        });

        test('403 prefers the server message and falls back to the account wording', async () => {
            respondWith(403, JSON.stringify({ title: 'Account locked' }));
            assert.strictEqual(await messageOf(), 'Account locked');

            respondWith(403, '');
            assert.strictEqual(await messageOf(), 'Account is not activated or access is forbidden.');
        });

        test('403 with a parseable body carrying none of the four fields throws the raw JSON', async () => {
            // Counter-intuitive and easy to "fix" by accident: `{}` parses, so
            // `parsedMessage` keeps the trimmed raw text and stays truthy, which
            // means the account-forbidden fallback is NOT reached. Asserted on
            // 403 specifically: on a status outside 400/401/403 the same body is
            // appended as detail instead of becoming the whole message.
            respondWith(403, '{}');
            assert.strictEqual(await messageOf(), '{}');
        });

        test('any other status is reported as status, statusText and detail', async () => {
            respondWith(500, JSON.stringify({ title: 'Database down' }), 'Internal Server Error');
            assert.strictEqual(await messageOf(), '500 Internal Server Error - Database down');
        });

        test('another status with no statusText uses the generic one', async () => {
            respondWith(502, '', '');
            assert.strictEqual(await messageOf(), '502 Unexpected error');
        });

        test('another status omits the detail when it only repeats statusText', async () => {
            // Otherwise the student reads "503 Service Unavailable - Service
            // Unavailable".
            respondWith(503, JSON.stringify({ title: 'Service Unavailable' }), 'Service Unavailable');
            assert.strictEqual(await messageOf(), '503 Service Unavailable');
        });

        test('the error-field priority is title, then message, then detail, then error', async () => {
            // All four present at once, so this fails under `makeRequest()`'s
            // order (`message` first). This is the assertion that makes the two
            // parsers provably separate implementations.
            respondWith(401, JSON.stringify({
                message: 'from message',
                detail: 'from detail',
                title: 'from title',
                error: 'from error',
            }));
            assert.strictEqual(await messageOf(), 'from title');

            respondWith(401, JSON.stringify({ detail: 'from detail', error: 'from error' }));
            assert.strictEqual(await messageOf(), 'from detail');

            respondWith(401, JSON.stringify({ error: 'from error' }));
            assert.strictEqual(await messageOf(), 'from error');
        });

        test('a non-JSON body is shown as its trimmed raw text', async () => {
            respondWith(401, '  Server refused the login  ');
            assert.strictEqual(await messageOf(), 'Server refused the login');
        });
    });

    test('should check Iris health', async () => {
        const mockStatus = { active: true };
        global.fetch = async (url: any) => {
            assert.ok(url.includes('/api/iris/courses/1/status'));
            return {
                ok: true,
                status: 200,
                json: async () => mockStatus,
            } as any;
        };

        const status = await apiService.checkIrisHealth(1);
        assert.strictEqual(status.active, true);
        assert.strictEqual(status.rateLimitInfo, undefined);
    });

    test('should get Iris chat settings', async () => {
        const courseId = 1;
        global.fetch = async (url: any) => {
            assert.ok(url.includes(`/api/iris/courses/${courseId}/iris-settings`));
            return {
                ok: true,
                status: 200,
                json: async () => ({ enabled: true }),
            } as any;
        };

        await apiService.getIrisCourseChatSettings(courseId);
    });

    test('should get chat messages', async () => {
        const sessionId = 123;
        const mockMessages = [{ id: 1, content: 'Hello' }];
        global.fetch = async (url: any) => {
            assert.ok(url.includes(`/api/iris/sessions/${sessionId}/messages`));
            return {
                ok: true,
                status: 200,
                json: async () => mockMessages,
            } as any;
        };

        const messages = await apiService.getChatMessages(sessionId);
        assert.deepStrictEqual(messages, mockMessages);
    });

    test('should send chat message', async () => {
        const sessionId = 123;
        const content = 'Hello Iris';
        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes(`/api/iris/sessions/${sessionId}/messages`));
            assert.strictEqual(options.method, 'POST');
            return {
                ok: true,
                status: 200,
                json: async () => ({ id: 2, content }),
            } as any;
        };

        await apiService.sendChatMessage(sessionId, content);
    });

    test('should send chat message with uncommitted files', async () => {
        const sessionId = 123;
        const content = 'Check these files';
        const uncommittedFiles = new Map<string, string>();
        uncommittedFiles.set('file1.java', 'content1');

        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes(`/api/iris/sessions/${sessionId}/messages`));
            assert.strictEqual(options.method, 'POST');
            const body = JSON.parse(options.body);
            assert.strictEqual(body.uncommittedFiles['file1.java'], 'content1');
            return {
                ok: true,
                status: 200,
                json: async () => ({ id: 3, content }),
            } as any;
        };

        await apiService.sendChatMessage(sessionId, content, uncommittedFiles);
    });

    test('should retry sending message without uncommitted files on 400 error', async () => {
        const sessionId = 123;
        const content = 'Check these files';
        const uncommittedFiles = new Map<string, string>();
        uncommittedFiles.set('file1.java', 'content1');

        let attempt = 0;
        global.fetch = async (_url: any, options: any) => {
            attempt++;
            if (attempt === 1) {
                const body = JSON.parse(options.body);
                assert.ok(body.uncommittedFiles);
                return {
                    ok: false,
                    status: 400,
                    text: async () => 'Bad Request',
                } as any;
            } else {
                const body = JSON.parse(options.body);
                assert.strictEqual(body.uncommittedFiles, undefined);
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ id: 3, content }),
                } as any;
            }
        };

        await apiService.sendChatMessage(sessionId, content, uncommittedFiles);
        assert.strictEqual(attempt, 2);
    });

    test('should get latest pending submission', async () => {
        const participationId = 1;
        const mockSubmission = { id: 100, submissionDate: '2023-01-01' };
        global.fetch = async (url: any) => {
            assert.ok(url.includes(`/api/programming/programming-exercise-participations/${participationId}/latest-pending-submission`));
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify(mockSubmission),
                json: async () => mockSubmission,
            } as any;
        };

        const submission = await apiService.getLatestPendingSubmission(participationId);
        assert.ok(submission);
        assert.strictEqual(submission.id, 100);
        assert.strictEqual(submission.submissionDate, '2023-01-01');
    });

    test('should return null if no pending submission', async () => {
        const participationId = 1;
        global.fetch = async () => ({
            ok: false,
            status: 404,
        } as any);

        const submission = await apiService.getLatestPendingSubmission(participationId);
        assert.strictEqual(submission, null);
    });

    test('getLatestPendingSubmission: empty body maps to null', async () => {
        const participationId = 7;
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => '',
        } as any);

        const submission = await apiService.getLatestPendingSubmission(participationId);
        assert.strictEqual(submission, null);
    });

    test('getLatestPendingSubmission: literal "null" body maps to null', async () => {
        const participationId = 8;
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => 'null',
        } as any);

        const submission = await apiService.getLatestPendingSubmission(participationId);
        assert.strictEqual(submission, null);
    });

    test('getLatestPendingSubmission: 500 propagates (no silent null)', async () => {
        const participationId = 9;
        global.fetch = async () => ({
            ok: false,
            status: 500,
            text: async () => '',
        } as any);

        await assert.rejects(
            () => apiService.getLatestPendingSubmission(participationId),
            (err: unknown) => err instanceof ApiError && err.status === 500,
        );
    });

    test('getLatestPendingSubmission: 401 propagates', async () => {
        const participationId = 10;
        global.fetch = async () => ({
            ok: false,
            status: 401,
            statusText: 'Unauthorized',
        } as any);

        await assert.rejects(
            () => apiService.getLatestPendingSubmission(participationId),
            (err: unknown) => err instanceof ApiError && err.status === 401,
        );
    });

    test('getLatestPendingSubmission: malformed non-empty JSON throws MalformedResponseError', async () => {
        const participationId = 11;
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => '{ this is not json',
        } as any);

        await assert.rejects(
            () => apiService.getLatestPendingSubmission(participationId),
            (err: unknown) => err instanceof MalformedResponseError
                && err.message.startsWith('Malformed pending-submission response'),
        );
    });

    test('getLatestPendingSubmission: valid JSON without numeric id throws MalformedResponseError', async () => {
        const participationId = 14;
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => '{}',
        } as any);

        await assert.rejects(
            () => apiService.getLatestPendingSubmission(participationId),
            (err: unknown) => err instanceof MalformedResponseError
                && err.message.includes('non-numeric id'),
        );
    });

    test('getLatestPendingSubmission: valid JSON with non-numeric id throws MalformedResponseError', async () => {
        const participationId = 15;
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => '{"id":"abc"}',
        } as any);

        await assert.rejects(
            () => apiService.getLatestPendingSubmission(participationId),
            (err: unknown) => err instanceof MalformedResponseError,
        );
    });

    test('getLatestPendingSubmission: array body throws MalformedResponseError', async () => {
        const participationId = 16;
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => '[]',
        } as any);

        await assert.rejects(
            () => apiService.getLatestPendingSubmission(participationId),
            (err: unknown) => err instanceof MalformedResponseError,
        );
    });

    test('getLatestPendingSubmission: id=null/false/empty-string all rejected (no Number() coercion)', async () => {
        const participationId = 19;
        for (const bogusId of ['null', 'false', '""']) {
            global.fetch = async () => ({
                ok: true,
                status: 200,
                text: async () => `{"id":${bogusId}}`,
            } as any);
            await assert.rejects(
                () => apiService.getLatestPendingSubmission(participationId),
                (err: unknown) => err instanceof MalformedResponseError,
                `id=${bogusId} must reject`,
            );
        }
    });

    test('getLatestResultWithFeedbacks: malformed JSON throws MalformedResponseError', async () => {
        const participationId = 17;
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => '{ broken',
        } as any);

        await assert.rejects(
            () => apiService.getLatestResultWithFeedbacks(participationId),
            (err: unknown) => err instanceof MalformedResponseError
                && err.message.startsWith('Malformed latest-result response'),
        );
    });

    test('getLatestResultWithFeedbacks: non-object body (array/primitive) throws MalformedResponseError', async () => {
        const participationId = 19;
        for (const bogus of ['[]', '42', '"ok"']) {
            global.fetch = async () => ({
                ok: true,
                status: 200,
                text: async () => bogus,
            } as any);
            await assert.rejects(
                () => apiService.getLatestResultWithFeedbacks(participationId),
                (err: unknown) => err instanceof MalformedResponseError,
                `body ${bogus} must reject`,
            );
        }
    });

    test('should mark message helpful', async () => {
        const sessionId = 1;
        const messageId = 1;
        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes(`/api/iris/sessions/${sessionId}/messages/${messageId}/helpful`));
            assert.strictEqual(options.method, 'PUT');
            assert.strictEqual(options.body, 'true');
            return {
                ok: true,
                status: 200,
            } as any;
        };

        await apiService.markMessageHelpful(sessionId, messageId, true);
    });

    test('should fallback to creating VCS token when none exists', async () => {
        const participationId = 9;
        let attempt = 0;
        const createdToken = 'created-token';

        // A current server without a token: both reads answer 404, then the current create succeeds.
        global.fetch = async (url: any, options: any) => {
            attempt++;
            if (options.method === 'GET') {
                return {
                    ok: false,
                    status: 404,
                    statusText: 'Not Found'
                } as any;
            }
            assert.ok(url.includes(`/student-git-token?participationId=${participationId}`));
            assert.strictEqual(options.method, 'PUT');
            return {
                ok: true,
                status: 200,
                text: async () => createdToken
            } as any;
        };

        const token = await apiService.getOrCreateVcsAccessToken(participationId);
        assert.strictEqual(attempt, 3);
        assert.strictEqual(token, createdToken);
    });

    test('getOrCreateVcsAccessToken: 401 propagates without PUT fallback', async () => {
        const participationId = 12;
        let attempt = 0;
        global.fetch = async () => {
            attempt++;
            return {
                ok: false,
                status: 401,
                statusText: 'Unauthorized',
            } as any;
        };

        await assert.rejects(
            () => apiService.getOrCreateVcsAccessToken(participationId),
            (err: unknown) => err instanceof ApiError && err.status === 401,
        );
        assert.strictEqual(attempt, 1, 'no PUT fallback should be attempted on auth failure');
    });

    test('getOrCreateVcsAccessToken: 500 propagates without PUT fallback', async () => {
        const participationId = 13;
        let attempt = 0;
        global.fetch = async () => {
            attempt++;
            return {
                ok: false,
                status: 500,
                statusText: 'Server Error',
                text: async () => '',
            } as any;
        };

        await assert.rejects(
            () => apiService.getOrCreateVcsAccessToken(participationId),
            (err: unknown) => err instanceof ApiError && err.status === 500,
        );
        assert.strictEqual(attempt, 1, 'no PUT fallback should be attempted on server error');
    });

    test('getOrCreateVcsAccessToken: network error propagates without PUT fallback', async () => {
        const participationId = 18;
        let attempt = 0;
        global.fetch = async () => {
            attempt++;
            throw new TypeError('fetch failed (network)');
        };

        await assert.rejects(
            () => apiService.getOrCreateVcsAccessToken(participationId),
            (err: unknown) => err instanceof TypeError,
        );
        assert.strictEqual(attempt, 1, 'no PUT fallback should be attempted on network failure');
    });

    test('should include auth headers and payload when sending chat message', async () => {
        const sessionId = 99;
        const content = 'ping';

        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes(`/api/iris/sessions/${sessionId}/messages`));
            assert.strictEqual(options.method, 'POST');
            assert.strictEqual(options.headers['Authorization'], 'Bearer test-token');
            assert.strictEqual(options.headers['Content-Type'], 'application/json');

            const body = JSON.parse(options.body);
            assert.ok(body.sentAt);
            assert.deepStrictEqual(body.content, [{ textContent: content, type: 'text' }]);

            return {
                ok: true,
                status: 200,
                json: async () => ({ id: 1 })
            } as any;
        };

        await apiService.sendChatMessage(sessionId, content);
    });

    test('should get current chat session via unified endpoint', async () => {
        const entityId = 42;
        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes('/api/iris/chat/sessions/current'));
            assert.ok(url.includes('mode=COURSE_CHAT'));
            assert.ok(url.includes(`entityId=${entityId}`));
            assert.strictEqual(options.method, 'POST');
            return { ok: true, status: 200, json: async () => ({ id: 123, mode: 'COURSE_CHAT', entityId, creationDate: '2026-07-01T10:00:00Z' }) } as any;
        };
        const detail = await apiService.getCurrentChat('COURSE_CHAT', entityId, 7);
        assert.strictEqual(detail.sessionId, 123);
    });

    test('should list chat sessions for course via overview endpoint', async () => {
        const courseId = 5;
        const rawSummaries = [
            { id: 1, entityId: 5, mode: 'COURSE_CHAT', creationDate: '2026-05-13T00:00:00Z' },
            { id: 2, entityId: 123, mode: 'PROGRAMMING_EXERCISE_CHAT', creationDate: '2026-05-13T01:00:00Z' },
        ];
        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes(`/api/iris/chat/courses/${courseId}/sessions/overview`));
            assert.ok(!options?.method || options.method === 'GET');
            return { ok: true, status: 200, json: async () => rawSummaries } as any;
        };
        const summaries = await apiService.listChatSessionsForCourse(courseId);
        assert.strictEqual(summaries.length, 2);
        assert.strictEqual(summaries[0].sessionId, 1);
        assert.strictEqual(summaries[0].courseId, courseId);
        assert.deepStrictEqual(summaries[0].context, { mode: 'COURSE_CHAT', entityId: 5, name: undefined });
        assert.strictEqual(summaries[1].sessionId, 2);
    });

    interface Captured { url: string; options: { method?: string; body?: string } }

    /** Serves one canned response per call and records what was sent. */
    function captureFetch(responses: Array<{ status?: number; json?: unknown }>): Captured[] {
        const calls: Captured[] = [];
        let i = 0;
        global.fetch = (async (url: any, options: any) => {
            calls.push({ url: String(url), options: options ?? {} });
            const r = responses[Math.min(i++, responses.length - 1)];
            const status = r.status ?? 200;
            return {
                ok: status < 400,
                status,
                text: async () => JSON.stringify(r.json ?? {}),
                json: async () => r.json ?? {},
            } as any;
        }) as typeof global.fetch;
        return calls;
    }

    test('createCourseSession posts courseId only', async () => {
        const calls = captureFetch([{ json: { id: 7, mode: 'COURSE_CHAT', entityId: 42, creationDate: '2026-07-01T10:00:00Z' } }]);
        const session = await apiService.createCourseSession(42);
        assert.strictEqual(session.sessionId, 7);
        assert.strictEqual(session.courseId, 42);
        assert.strictEqual(calls[0].url, 'https://artemis.example.com/api/iris/chat/sessions?courseId=42');
        assert.strictEqual(calls[0].options.method, 'POST');
    });

    test('getCurrentChat parses mode, entityId, title, activity and messages', async () => {
        captureFetch([{
            json: {
                id: 9, mode: 'PROGRAMMING_EXERCISE_CHAT', entityId: 5, title: 'BFS',
                creationDate: '2026-07-01T10:00:00Z', lastActivityDate: '2026-07-02T10:00:00Z',
                messages: [{ id: 1, sender: 'USER', content: [{ textContent: 'hi', type: 'text' }] }],
            },
        }]);
        const detail = await apiService.getCurrentChat('PROGRAMMING_EXERCISE_CHAT', 5, 42);
        assert.deepStrictEqual(detail.context, { mode: 'PROGRAMMING_EXERCISE_CHAT', entityId: 5 });
        assert.strictEqual(detail.courseId, 42);
        assert.strictEqual(detail.lastActivity, Date.parse('2026-07-02T10:00:00Z'));
        assert.strictEqual(detail.messages.length, 1);
    });

    test('absent messages parse as an empty array', async () => {
        // @JsonInclude(NON_EMPTY) omits `messages` entirely when the session is empty.
        captureFetch([{ json: { id: 9, mode: 'COURSE_CHAT', entityId: 42, creationDate: '2026-07-01T10:00:00Z' } }]);
        const detail = await apiService.getCurrentChat('COURSE_CHAT', 42, 42);
        assert.deepStrictEqual(detail.messages, []);
    });

    test('an unknown mode is preserved verbatim and does not throw', async () => {
        captureFetch([{ json: { id: 9, mode: 'FUTURE_CHAT', entityId: 3, creationDate: '2026-07-01T10:00:00Z' } }]);
        const detail = await apiService.getChatSessionById(42, 9);
        assert.strictEqual(detail.context.mode, 'FUTURE_CHAT');
    });

    test('a session without mode or entityId is REJECTED, not defaulted', async () => {
        // Defaulting would infer a committed context, which invariant 3 forbids:
        // the extension would believe this is a course chat, stage another topic
        // onto it, and rehome it on the next send.
        captureFetch([{ json: { id: 9, creationDate: '2026-07-01T10:00:00Z' } }]);
        await assert.rejects(() => apiService.getChatSessionById(42, 9), MalformedResponseError);
    });

    test('sendChatMessage puts pendingContext in the body', async () => {
        const calls = captureFetch([{ json: { id: 11 } }]);
        await apiService.sendChatMessage(9, 'hallo', undefined, { mode: 'PROGRAMMING_EXERCISE_CHAT', entityId: 5 });
        const body = JSON.parse(String(calls[0].options.body));
        assert.deepStrictEqual(body.pendingContext, { mode: 'PROGRAMMING_EXERCISE_CHAT', entityId: 5 });
        assert.strictEqual(body.messageDifferentiator, undefined);
    });

    test('the uncommitted-files 400 retry keeps pendingContext', async () => {
        const calls = captureFetch([{ status: 400 }, { json: { id: 11 } }]);
        await apiService.sendChatMessage(9, 'hallo', new Map([['A.java', 'class A {}']]), { mode: 'COURSE_CHAT', entityId: 42 });
        const retryBody = JSON.parse(String(calls[1].options.body));
        assert.strictEqual(retryBody.uncommittedFiles, undefined);
        assert.deepStrictEqual(retryBody.pendingContext, { mode: 'COURSE_CHAT', entityId: 42 });
    });

    test('a 400 without uncommitted files is not retried', async () => {
        // Otherwise a pendingContext 400 is re-sent identically, twice.
        const calls = captureFetch([{ status: 400 }]);
        await assert.rejects(() => apiService.sendChatMessage(9, 'hallo', undefined, { mode: 'COURSE_CHAT', entityId: 42 }));
        assert.strictEqual(calls.length, 1);
    });

    test('listChatSessionsForCourse parses title, entityName and lastActivityDate', async () => {
        captureFetch([{
            json: [{
                id: 3, entityId: 5, entityName: 'BFS', title: 'Endlosschleife',
                creationDate: '2026-07-01T10:00:00Z', lastActivityDate: '2026-07-02T10:00:00Z',
                mode: 'PROGRAMMING_EXERCISE_CHAT',
            }],
        }]);
        const [summary] = await apiService.listChatSessionsForCourse(42);
        assert.strictEqual(summary.title, 'Endlosschleife');
        assert.strictEqual(summary.context.name, 'BFS');
        assert.strictEqual(summary.lastActivity, Date.parse('2026-07-02T10:00:00Z'));
    });

    test('a summary without lastActivityDate falls back to creationDate', async () => {
        captureFetch([{ json: [{ id: 3, entityId: 5, creationDate: '2026-07-01T10:00:00Z', mode: 'COURSE_CHAT' }] }]);
        const [summary] = await apiService.listChatSessionsForCourse(42);
        assert.strictEqual(summary.lastActivity, Date.parse('2026-07-01T10:00:00Z'));
    });

    test('getCoursesForDashboard: rejects when body is an array (not an object)', async () => {
        global.fetch = async () => ({
            ok: true,
            status: 200,
            json: async () => [{ courses: [] }],
        } as any);
        await assert.rejects(
            () => apiService.getCoursesForDashboard(),
            (err: unknown) => err instanceof MalformedResponseError && /expected object, got array/.test(err.message),
        );
    });

    test('getArchivedCourses: rejects when body is not an array', async () => {
        global.fetch = async () => ({
            ok: true,
            status: 200,
            json: async () => ({ items: [] }),
        } as any);
        await assert.rejects(
            () => apiService.getArchivedCourses(),
            (err: unknown) => err instanceof MalformedResponseError && /expected array, got object/.test(err.message),
        );
    });

    test('getCurrentChat: rejects when session id is missing or non-numeric', async () => {
        global.fetch = async () => ({
            ok: true,
            status: 200,
            json: async () => ({ mode: 'COURSE_CHAT' }),
        } as any);
        await assert.rejects(
            () => apiService.getCurrentChat('COURSE_CHAT', 1, 42),
            (err: unknown) => err instanceof MalformedResponseError && /missing or non-number field "id"/.test(err.message),
        );
    });

    test('listChatSessionsForCourse: rejects element with missing required field', async () => {
        global.fetch = async () => ({
            ok: true,
            status: 200,
            json: async () => [{ id: 1, entityId: 2, creationDate: '2026-01-01', mode: 'COURSE_CHAT' }, { id: 3 }],
        } as any);
        await assert.rejects(
            () => apiService.listChatSessionsForCourse(1),
            (err: unknown) => err instanceof MalformedResponseError && /IrisChatSessionSummary\[1\]/.test(err.message),
        );
    });

    test('should throw when authentication succeeds without cookie', async () => {
        let storeCalled = false;
        (authManager as any).storeArtemisCredentials = async () => {
            storeCalled = true;
        };

        global.fetch = async () => ({
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => ({ access_token: 'token' })
        } as any);

        try {
            await apiService.authenticate('user', 'pass');
            assert.fail('Expected authenticate to throw when cookie missing');
        } catch (error: unknown) {
            assert.ok(error instanceof Error);
            assert.ok(error.message.includes('no JWT token received'));
            assert.strictEqual(storeCalled, false, 'credentials should not be stored');
        }
    });

    test('should abort a hanging request after the request timeout', async () => {
        // A server that accepts the connection but never responds: the fetch promise
        // only settles if its abort signal fires.
        global.fetch = ((_url: any, options: any) => new Promise((_resolve, reject) => {
            const signal: AbortSignal | undefined = options?.signal;
            signal?.addEventListener('abort', () => reject(signal.reason));
        })) as any;

        const clock = sinon.useFakeTimers();
        try {
            const pending = apiService.getCurrentUser();
            let settled = false;
            pending.then(() => { settled = true; }, () => { settled = true; });

            await clock.tickAsync(CONFIG.API.REQUEST_TIMEOUT_MS + 1000);

            // settled check fails fast if the timeout is ever removed (rather than hanging CI).
            assert.ok(settled, 'request should have been aborted after the timeout');
            await assert.rejects(
                pending,
                (err: unknown) => err instanceof DOMException && err.name === 'TimeoutError',
            );
        } finally {
            clock.restore();
        }
    });

    test('logoutFromServer aborts on its short timeout and stays best-effort', async () => {
        // Logout uses a shorter timeout than other calls; verify it aborts well before
        // the default request timeout and that the best-effort method never rejects.
        let aborted = false;
        global.fetch = ((_url: any, options: any) => new Promise((_resolve, reject) => {
            const signal: AbortSignal | undefined = options?.signal;
            signal?.addEventListener('abort', () => { aborted = true; reject(signal.reason); });
        })) as any;

        const clock = sinon.useFakeTimers();
        try {
            const done = apiService.logoutFromServer();
            let resolved = false;
            let threw = false;
            done.then(() => { resolved = true; }, () => { threw = true; });

            // Past the logout timeout but below the default request timeout.
            await clock.tickAsync(CONFIG.API.LOGOUT_TIMEOUT_MS + 500);

            assert.ok(aborted, 'logout request should be aborted by the short logout timeout');
            assert.ok(resolved && !threw, 'logout must remain best-effort (never reject)');
        } finally {
            clock.restore();
        }
    });

    test('logoutFromServer posts to the logout endpoint with the Desktop cookie, and no Bearer header', async () => {
        const desktopAuth = new AuthManager(new MockExtensionContext());
        await desktopAuth.storeArtemisCredentials('jwt=desktop-token', true);
        let seen: { url: string; init: any } | undefined;
        global.fetch = (async (url: any, init: any) => { seen = { url, init }; return { ok: true, status: 200 }; }) as any;

        await new TestableArtemisApiService(desktopAuth).logoutFromServer();

        assert.strictEqual(seen?.url, `https://artemis.example.com${CONFIG.API.ENDPOINTS.LOGOUT}`);
        assert.strictEqual(seen?.init.method, 'POST');
        assert.strictEqual(seen?.init.headers['Cookie'], 'jwt=desktop-token');
        assert.strictEqual(seen?.init.headers['Authorization'], undefined, 'never both');
    });

    test('logoutFromServer posts with the raw Bearer token in Theia, and no cookie', async () => {
        const theiaAuth = new AuthManager(new MockExtensionContext());
        theiaAuth.enableBearerAuth();
        await theiaAuth.storeArtemisCredentials('theia-token', false);
        let seen: any;
        global.fetch = (async (_url: any, init: any) => { seen = init; return { ok: true, status: 200 }; }) as any;

        await new TestableArtemisApiService(theiaAuth).logoutFromServer();

        assert.strictEqual(seen.method, 'POST');
        assert.strictEqual(seen.headers['Authorization'], 'Bearer theia-token');
        assert.strictEqual(seen.headers['Cookie'], undefined, 'never both');
    });

    test('logoutFromServer stays best-effort when the server URL itself cannot be resolved', async () => {
        // The URL is resolved from VS Code configuration, which can throw. That
        // resolution has to stay inside logout's swallow: callers clear the local
        // credential only AFTER this await, so a throw here would leave the user
        // signed in locally with no way out. Regression guard for the extraction
        // of postLogout, which moved the try boundary.
        let fetched = false;
        global.fetch = (async () => { fetched = true; return { ok: true } as any; }) as any;

        const throwing = new (class extends ArtemisApiService {
            protected getServerUrl(): string {
                throw new Error('no workspace configuration available');
            }
        })(authManager);

        await throwing.logoutFromServer();
        assert.strictEqual(fetched, false, 'no request is made when the URL cannot be resolved');
    });

    test('logoutFromServer makes no request at all when nothing is signed in', async () => {
        let fetched = false;
        global.fetch = (async () => { fetched = true; return { ok: true } as any; }) as any;
        authManager.getAuthHeaders = async () => ({});

        await apiService.logoutFromServer();
        assert.strictEqual(fetched, false, 'with no credential there is nothing to tell the server');
    });

    test('logoutFromServer swallows a non-OK response as readily as a thrown one', async () => {
        // Both branches end the same way for the caller; only the log differs.
        global.fetch = (async () => ({ ok: false, status: 503 })) as any;
        await apiService.logoutFromServer();

        global.fetch = (async () => ({ ok: true, status: 200 })) as any;
        await apiService.logoutFromServer();
    });

    test('exchangeCodeForToken tells the user to retry only when the code itself was rejected', async () => {
        // 401 is what the endpoint returns for a code that is spent, wrong, or whose
        // PKCE verifier does not match. Retrying is the correct advice here, and only here.
        global.fetch = (async () => ({ ok: false, status: 401, text: async () => '' })) as any;

        await assert.rejects(
            () => apiService.exchangeCodeForToken('replayed-code', 'verifier-12345678901234567890123456789012345'),
            (err: unknown) => err instanceof Error
                && /login code has expired or is invalid/.test(err.message)
                && /try logging in again/.test(err.message),
        );
    });

    test('authenticate puts rememberMe on the wire, defaulting to false', async () => {
        // The default lives on the service method; the free function behind it
        // takes the flag as required, so the default has exactly one home.
        const sent: unknown[] = [];
        global.fetch = (async (_url: any, options: any) => {
            sent.push(JSON.parse(options.body));
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'jwt=t; Path=/' },
            } as any;
        }) as any;

        await apiService.authenticate('user', 'pass');
        await apiService.authenticate('user', 'pass', true);

        assert.deepStrictEqual(
            sent.map((b) => (b as { rememberMe: boolean }).rememberMe),
            [false, true],
        );
    });

    // The 202 body is what distinguishes a deliberate course-off from an in-flight
    // single-flight skip from a missing endpoint (404, degrade to the lamp). These guard
    // the actual JSON parsing in postStruggleIntervention, which the orchestrator test cannot see (it stubs the result).
    const struggleBody = { struggleSignal: {}, uncommittedFiles: {} } as any;

    test('postStruggleIntervention: 202 {accepted:false, courseDisabled:true} → course-off', async () => {
        global.fetch = async (url: any) => {
            assert.ok(url.includes('/api/iris/chat/exercises/42/struggle-intervention'));
            return { ok: true, status: 202, json: async () => ({ accepted: false, courseDisabled: true, exerciseId: 42 }) } as any;
        };
        assert.strictEqual(await apiService.postStruggleIntervention(42, struggleBody), 'course-off');
    });

    test('postStruggleIntervention: 202 in-flight {accepted:false, courseDisabled:false} → accepted (NOT course-off)', async () => {
        global.fetch = async () => ({ ok: true, status: 202, json: async () => ({ accepted: false, courseDisabled: false, exerciseId: 42 }) } as any);
        assert.strictEqual(await apiService.postStruggleIntervention(42, struggleBody), 'accepted');
    });

    test('postStruggleIntervention: 202 in-flight with courseDisabled ABSENT → accepted', async () => {
        global.fetch = async () => ({ ok: true, status: 202, json: async () => ({ accepted: false, exerciseId: 42 }) } as any);
        assert.strictEqual(await apiService.postStruggleIntervention(42, struggleBody), 'accepted');
    });

    test('postStruggleIntervention: 202 {accepted:true} → accepted', async () => {
        global.fetch = async () => ({ ok: true, status: 202, json: async () => ({ accepted: true, courseDisabled: false, exerciseId: 42, jobId: 'tok' }) } as any);
        assert.strictEqual(await apiService.postStruggleIntervention(42, struggleBody), 'accepted');
    });

    test('postStruggleIntervention: 404 → unavailable (feature missing → lamp)', async () => {
        global.fetch = async () => ({ ok: false, status: 404, statusText: 'Not Found' } as any);
        assert.strictEqual(await apiService.postStruggleIntervention(42, struggleBody), 'unavailable');
    });

    test('postStruggleIntervention: 500 → failed (silent)', async () => {
        global.fetch = async () => ({ ok: false, status: 500, statusText: 'Internal Server Error' } as any);
        assert.strictEqual(await apiService.postStruggleIntervention(42, struggleBody), 'failed');
    });

   test('should exchange code and codeVerifier for JWT token via POST', async () => {
        const code = 'valid-code-123';
        const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk_valid_verifier';
        const mockJwt = 'mock.jwt.token.string';

        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes('/api/core/public/exchange-code'));
            assert.strictEqual(options?.method, 'POST');
            assert.strictEqual(options?.headers?.['Content-Type'], 'application/json');
            assert.strictEqual(options?.headers?.['Authorization'], undefined,
                'the exchange endpoint is public, sending credentials would be pointless and leaky');

            const body = JSON.parse(options?.body);
            assert.strictEqual(body.code, code);
            assert.strictEqual(body.codeVerifier, verifier);

            return {
                ok: true,
                status: 200,
                text: async () => mockJwt,
            } as any;
        };

        const token = await apiService.exchangeCodeForToken(code, verifier);
        assert.strictEqual(token, mockJwt);
    });

    test('should properly serialize JSON body containing special characters', async () => {
        const codeWithSpecialChars = 'code+with/special=chars';
        const verifierWithSpecialChars = 'verifier-with_special~chars.12345678901234567890';

        global.fetch = async (url: any, options: any) => {
            assert.ok(url.includes('/api/core/public/exchange-code'));
            assert.strictEqual(options?.method, 'POST');

            const body = JSON.parse(options?.body);
            assert.strictEqual(body.code, codeWithSpecialChars);
            assert.strictEqual(body.codeVerifier, verifierWithSpecialChars);

            return {
                ok: true,
                status: 200,
                text: async () => 'jwt-token',
            } as any;
        };

        const token = await apiService.exchangeCodeForToken(codeWithSpecialChars, verifierWithSpecialChars);
        assert.strictEqual(token, 'jwt-token');
    });

    test('should throw error when exchange code is expired or invalid (401/404)', async () => {
        global.fetch = async () => ({
            ok: false,
            status: 404,
            text: async () => 'Not Found',
        } as any);

        // A 404 from THIS endpoint means the route is absent, so the server is too old
        // for the extension's single sign-on. No number of retries can make it appear,
        // which is why this must not reuse the expired-code message.
        await assert.rejects(
            () => apiService.exchangeCodeForToken('expired-code', 'verifier-12345678901234567890123456789012345'),
            (err: unknown) => err instanceof Error
                && /too old for single sign-on/.test(err.message)
                && !/try logging in again/.test(err.message),
        );
    });

    test('should throw when the exchange returns an empty body', async () => {
        global.fetch = async () => ({
            ok: true,
            status: 200,
            text: async () => '   ',
        } as any);

        await assert.rejects(
            () => apiService.exchangeCodeForToken('valid-code', 'verifier-12345678901234567890123456789012345'),
            (err: unknown) => err instanceof Error && err.message.includes('empty token'),
        );
    });

    test('should throw error on server error status (500)', async () => {
        global.fetch = async () => ({
            ok: false,
            status: 500,
            text: async () => 'Internal Server Error',
        } as any);

        await assert.rejects(
            () => apiService.exchangeCodeForToken('valid-code', 'verifier-12345678901234567890123456789012345'),
            (err: unknown) => err instanceof Error && err.message.includes('status 500'),
        );
    });
});
