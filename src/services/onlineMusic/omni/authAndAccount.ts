import type { UnifiedSong } from '../../../types';
import type {
    LoginDiagnosticLine,
    LoginLocalService,
    LoginMethod,
    LoginSelfCheckResult,
    LoginState,
    LoginTexts,
    OmniCollection,
    OmniPage,
    OmniProviderId,
    OmniSearchKind,
    OnlineSearchProvider,
    ProviderLoginForm,
    ProviderSearchContext,
    ProviderSetupView,
} from '../../../types/onlineMusic';
import {
    getOnlineMusicProvider,
    providerSupports,
    requireOnlineMusicProvider,
} from '../providerRegistry';
import { diagnosticLine } from '../login/loginDiagnosticReport';
import { errorMessage } from '../../../utils/errorText';
import type { AccountReadOutcome, AccountReadReason } from '../account/accountRead';
import {
    emptyPage,
    isSourceShown,
    runLoginStep,
    unsupported,
    withActiveProvider,
    type PageInput,
} from './context';
import { accountReads } from './collectionsAndLikes';

// src/services/onlineMusic/omni/authAndAccount.ts
// Search routing, login lifecycle, diagnostics, post-login setup, and account reads/sign-out.

// A search with the caller's context (`ProviderSearchContext`) where it gave one, handed on as it
// is; a search without one reaches the provider as the host's own searches always have.
const searchWith = (
    search: OnlineSearchProvider,
    query: string,
    page: PageInput,
    context?: ProviderSearchContext,
): Promise<OmniPage<UnifiedSong>> => (
    context
        ? search.searchSongs(query, page.limit, page.offset, context)
        : search.searchSongs(query, page.limit, page.offset)
);

// `context.session` keeps a caller's paging apart from the host's own (`ProviderSearchContext`);
// without it the search is the host UI's.
export const searchSongs = async (
    query: string,
    page: PageInput,
    context?: ProviderSearchContext,
): Promise<OmniPage<UnifiedSong>> => (
    withActiveProvider(async provider => {
        if (!providerSupports(provider, 'search') || !provider.search) return emptyPage(page.offset);
        return searchWith(provider.search, query, page, context);
    })
);

export const searchProviderSongs = async (
    providerId: OmniProviderId,
    query: string,
    page: PageInput,
    context?: ProviderSearchContext,
): Promise<OmniPage<UnifiedSong>> => {
    const provider = requireOnlineMusicProvider(providerId);
    if (!providerSupports(provider, 'search') || !provider.search) return emptyPage(page.offset);
    return searchWith(provider.search, query, page, context);
};

// What the provider's search finds: songs wherever it searches, albums and playlists where it has
// a search for them and also opens them. Empty for a provider that is not there or has no search.
export const getProviderSearchKinds = (providerId: OmniProviderId): OmniSearchKind[] => {
    const provider = getOnlineMusicProvider(providerId);
    if (!provider || !providerSupports(provider, 'search') || !provider.search) return [];
    const search = provider.search;
    return [
        'song' as const,
        ...(search.searchAlbums && providerSupports(provider, 'albums') ? ['album' as const] : []),
        ...(search.searchPlaylists && providerSupports(provider, 'playlists') ? ['playlist' as const] : []),
    ];
};

// Albums or playlists found at one provider (`getProviderSearchKinds` says which it finds); an
// empty page where it finds none of the kind.
export const searchProviderCollections = async (
    providerId: OmniProviderId,
    kind: Exclude<OmniSearchKind, 'song'>,
    query: string,
    page: PageInput,
): Promise<OmniPage<OmniCollection>> => {
    if (!getProviderSearchKinds(providerId).includes(kind)) return emptyPage(page.offset);
    const search = requireOnlineMusicProvider(providerId).search;
    if (!search) return emptyPage(page.offset);
    const found = kind === 'album'
        ? await search.searchAlbums?.(query, page.limit, page.offset)
        : await search.searchPlaylists?.(query, page.limit, page.offset);
    if (!found) return emptyPage(page.offset);
    // A provider names its own collections: one that answers with another's would open nowhere.
    return { ...found, items: found.items.filter(collection => collection.providerId === providerId) };
};

// 登录窗口里这个平台自己的标题和说明（i18n key）；没有声明就回 null。
export const getLoginTexts = (providerId: OmniProviderId): LoginTexts | null => (
    getOnlineMusicProvider(providerId)?.auth?.getLoginTexts?.() ?? null
);

// 登录要靠的、可以在登录窗口里重启的本地服务；这个平台没有就回 null。
export const getLoginLocalService = (providerId: OmniProviderId): LoginLocalService | null => (
    getOnlineMusicProvider(providerId)?.auth?.localService ?? null
);

// 没有这个能力就回空数组，UI 据此走单步流程；netease / kugou 完全不受影响。
export const getLoginMethods = (providerId: OmniProviderId): LoginMethod[] => (
    requireOnlineMusicProvider(providerId).auth?.getLoginMethods?.() ?? []
);

export const resolveLoginMethods = async (providerId: OmniProviderId): Promise<LoginMethod[]> => {
    const auth = requireOnlineMusicProvider(providerId).auth;
    if (!auth) return [];
    return auth.resolveLoginMethods?.() ?? auth.getLoginMethods?.() ?? [];
};

// 表单式登录：provider 声明了字段，登录窗口按声明渲染表单；没有就回 null（UI 走扫码/浏览器流程）。
// 宽松查询（像 getLoginTexts）：界面在选中一行时就要问，平台未注册时也要能回答“没有表单”。
export const getLoginForm = (providerId: OmniProviderId): ProviderLoginForm | null => (
    getOnlineMusicProvider(providerId)?.auth?.getLoginForm?.() ?? null
);

// 提交表单式登录：字段值交给 provider 自己完成登录。
export const submitLoginForm = async (providerId: OmniProviderId, values: Record<string, string>): Promise<unknown> => {
    const auth = requireOnlineMusicProvider(providerId).auth;
    if (typeof auth?.submitLoginForm !== 'function') return unsupported(providerId, 'form-login');
    const submit = auth.submitLoginForm.bind(auth);
    return runLoginStep(auth, 'form', () => submit(values));
};

// 扫码的 provider 回二维码图片；在浏览器里确认的登录没有图片，回空串。
export const startLogin = async (providerId: OmniProviderId, methodId?: string): Promise<{ key: string; imageUrl: string }> => {
    const provider = requireOnlineMusicProvider(providerId);
    const auth = provider.auth;
    if (typeof auth?.startLogin !== 'function' || (!auth.createQr && !auth.openLoginPage)) {
        return unsupported(providerId, 'qr-login');
    }
    const start = auth.startLogin.bind(auth);
    return runLoginStep(auth, 'start', async () => {
        const key = await start(methodId);
        return { key, imageUrl: auth.createQr ? await auth.createQr(key) : '' };
    });
};

// 在浏览器里确认的登录：没有二维码，UI 留一个打开浏览器的按钮。
export const confirmsLoginInBrowser = (providerId: OmniProviderId): boolean => {
    const auth = requireOnlineMusicProvider(providerId).auth;
    return Boolean(auth?.openLoginPage && !auth.createQr);
};

// 这一次登录的页面由 provider 自己打开、不能再打开一次（`opensLoginPageItself`）。
export const opensLoginPageItself = (providerId: OmniProviderId, key: string): boolean => (
    requireOnlineMusicProvider(providerId).auth?.opensLoginPageItself?.(key) === true
);

export const openLoginPage = async (providerId: OmniProviderId, key: string): Promise<void> => {
    const auth = requireOnlineMusicProvider(providerId).auth;
    if (typeof auth?.openLoginPage !== 'function') return unsupported(providerId, 'qr-login-page');
    const open = auth.openLoginPage.bind(auth);
    await runLoginStep(auth, 'open', () => open(key));
};

export const checkLogin = async (providerId: OmniProviderId, key: string): Promise<LoginState> => {
    const auth = requireOnlineMusicProvider(providerId).auth;
    if (typeof auth?.checkLogin !== 'function') return unsupported(providerId, 'qr-login');
    const check = auth.checkLogin.bind(auth);
    return runLoginStep(auth, 'check', () => check(key));
};

// 没有这个能力就静默 no-op：netease / kugou 的扫码流程完全不受影响。
export const cancelLogin = async (providerId: OmniProviderId, key: string): Promise<void> => {
    await requireOnlineMusicProvider(providerId).auth?.cancelLogin?.(key);
};

// 诊断是失败之后的补救手段，自己不能再失败：provider 没实现就回空，抛错就把错误写进报告。
export const getLoginDiagnostics = async (providerId: OmniProviderId): Promise<LoginDiagnosticLine[]> => {
    try {
        return await requireOnlineMusicProvider(providerId).auth?.getLoginDiagnostics?.() ?? [];
    } catch (error) {
        return [diagnosticLine`provider diagnostics unavailable: ${errorMessage(error)}`];
    }
};

// 登录失败后的主动自检：没有这个能力的 provider（mod 源也是）回 false / null。
// 自检本身出错时照常抛出，由登录记进时间线与报告。
export const canRunLoginSelfCheck = (providerId: OmniProviderId): boolean => (
    Boolean(requireOnlineMusicProvider(providerId).auth?.canRunLoginSelfCheck?.())
);

export const runLoginSelfCheck = async (providerId: OmniProviderId): Promise<LoginSelfCheckResult | null> => (
    await requireOnlineMusicProvider(providerId).auth?.runLoginSelfCheck?.() ?? null
);

// 登录读到账号之后还要不要多查一步（`checkAfterLogin`）。宽松查询：平台不在了就是不查。
export const checksAfterLogin = (providerId: OmniProviderId): boolean => (
    typeof getOnlineMusicProvider(providerId)?.auth?.checkAfterLogin === 'function'
);

// 登录之后的那一步检查：回一份要用的人做完的配置清单，没有要做的回 null。抛错照常抛出，由账户 controller 记日志。
export const checkAfterLogin = async (providerId: OmniProviderId, methodId: string | null): Promise<ProviderSetupView | null> => (
    await requireOnlineMusicProvider(providerId).auth?.checkAfterLogin?.(methodId) ?? null
);

// 平台有没有配置清单（账号那一幅、命令面板与播放失败的提示据它给「播放设置」的入口）。宽松查询。
export const hasSetup = (providerId: OmniProviderId): boolean => (
    typeof getOnlineMusicProvider(providerId)?.auth?.getSetup === 'function'
);

export const getSetup = async (providerId: OmniProviderId): Promise<ProviderSetupView | null> => (
    await requireOnlineMusicProvider(providerId).auth?.getSetup?.() ?? null
);

export const runSetupAction = async (
    providerId: OmniProviderId,
    stepId: string,
    actionId: string,
    value?: string,
): Promise<ProviderSetupView> => {
    const auth = requireOnlineMusicProvider(providerId).auth;
    if (!auth?.runSetupAction) return unsupported(providerId, 'setup');
    return auth.runSetupAction(stepId, actionId, value);
};

// 只有明确声明了这一次登录有效期的 provider 才由前端计时；其余照旧只认后端报出的过期状态。
export const getLoginTtlMs = (providerId: OmniProviderId): number | null => {
    const ttlMs = requireOnlineMusicProvider(providerId).auth?.getLoginTtlMs?.();
    return typeof ttlMs === 'number' && ttlMs > 0 ? ttlMs : null;
};

// Reads who is signed in to a provider, their playlists and their liked songs from the
// platform, and settles them in the account store (account/accountRead.ts): at app start,
// after a sign-in, at a platform switch and for the sync button. A read asked for while one
// of the provider is under way joins it. Never rejects.
// A source that is not shown (used only for matching, plan §5.3) counts as signed out: it is not asked, and
// what it kept stays as it is for when it is enabled again.
export const readAccount = (providerId: OmniProviderId, reason: AccountReadReason): Promise<AccountReadOutcome> => {
    if (!isSourceShown(providerId)) {
        console.info(`[Omni] the account of ${providerId} is not read (${reason}): the source is not enabled`);
        return Promise.resolve('not asked');
    }
    return accountReads.read(providerId, reason);
};

// The listener signs out of a provider: the account leaves the screen at once, the platform
// is told, and what was kept of the account on disk goes. Never rejects.
export const signOutAccount = (providerId: OmniProviderId): Promise<void> => accountReads.signOut(providerId);

// Reads the playlists of the account shown again, after a change made to one in Folia and
// when the home screen is entered, and keeps them with the account. Rejects where they could
// not be read.
export const refreshProviderPlaylists = (providerId: OmniProviderId): Promise<OmniCollection[]> => (
    accountReads.readPlaylists(providerId)
);
