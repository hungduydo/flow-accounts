import { Platform } from '@prisma/client';
import { encrypt } from '../../utils/encryption';
import { log } from '../../utils/logger';

const FB_APP_ID = process.env.FACEBOOK_APP_ID!;
const FB_APP_SECRET = process.env.FACEBOOK_APP_SECRET!;
const BACKEND_URL = `http://localhost:${process.env.PORT || 4000}`;
// Note: Both Facebook and Instagram use this same redirect URI (both use Facebook's OAuth)
const REDIRECT_URI = `${BACKEND_URL}/api/oauth/callback/facebook`;

const FB_SCOPES = [
  'public_profile',
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'instagram_basic',
  'instagram_content_publish',
].join(',');

export function getFacebookOAuthUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: FB_APP_ID,
    redirect_uri: REDIRECT_URI,
    scope: FB_SCOPES,
    state,
    response_type: 'code',
    auth_type: 'rerequest',
  });
  return `https://www.facebook.com/v25.0/dialog/oauth?${params}`;
}

export type FacebookPendingPage = {
  id: string;
  name: string;
  category: string;
  encryptedAccessToken: string;
  tokenExpiresAt: string;
  pictureUrl: string | null;
  // Instagram Business linked to this page (if any)
  instagram?: {
    id: string;
    name: string;
    username: string;
    followersCount: number | null;
  };
};

/** Exchange code → fetch all pages + their tokens. Returns raw page list for user to pick from. */
export async function getFacebookPages(code: string): Promise<FacebookPendingPage[]> {
  log.debug('[FB] Exchanging code for short-lived token');

  // Exchange code for short-lived token
  const tokenUrl = new URL('https://graph.facebook.com/v25.0/oauth/access_token');
  tokenUrl.searchParams.set('client_id', FB_APP_ID);
  tokenUrl.searchParams.set('client_secret', FB_APP_SECRET);
  tokenUrl.searchParams.set('redirect_uri', REDIRECT_URI);
  tokenUrl.searchParams.set('code', code);

  const tokenRes = await fetch(tokenUrl.toString());
  const tokenRaw = await tokenRes.text();
  log.debug('[FB] Token exchange response', { status: tokenRes.status, body: tokenRaw });
  if (!tokenRes.ok) throw new Error(`Facebook token exchange failed (${tokenRes.status}): ${tokenRaw}`);
  const tokenData = JSON.parse(tokenRaw) as { access_token: string };

  // Exchange for long-lived user token (60 days)
  log.debug('[FB] Exchanging for long-lived token');
  const llUrl = new URL('https://graph.facebook.com/v25.0/oauth/access_token');
  llUrl.searchParams.set('grant_type', 'fb_exchange_token');
  llUrl.searchParams.set('client_id', FB_APP_ID);
  llUrl.searchParams.set('client_secret', FB_APP_SECRET);
  llUrl.searchParams.set('fb_exchange_token', tokenData.access_token);

  const llRes = await fetch(llUrl.toString());
  const llRaw = await llRes.text();
  log.debug('[FB] Long-lived token response', { status: llRes.status, body: llRaw });
  if (!llRes.ok) throw new Error(`Facebook long-lived token exchange failed (${llRes.status}): ${llRaw}`);
  const llData = JSON.parse(llRaw) as { access_token: string; expires_in?: number };
  const userToken = llData.access_token;
  const expiresAt = new Date(Date.now() + (llData.expires_in ?? 60 * 24 * 3600) * 1000);

  // Get all pages with their individual page access tokens + linked Instagram accounts + picture
  log.debug('[FB] Fetching pages list (me/accounts)');
  const pagesRes = await fetch(
    `https://graph.facebook.com/v25.0/me/accounts?fields=id,name,category,access_token,picture{url},instagram_business_account{id,name,username,followers_count}&access_token=${userToken}`
  );
  const pagesRaw = await pagesRes.text();
  log.debug('[FB] Pages response', { status: pagesRes.status, body: pagesRaw });
  if (!pagesRes.ok) throw new Error(`Failed to fetch pages (${pagesRes.status}): ${pagesRaw}`);

  type RawPage = {
    id: string;
    name: string;
    category?: string;
    access_token: string;
    picture?: { data?: { url?: string } };
    instagram_business_account?: { id: string; name: string; username?: string; followers_count?: number };
  };
  const pagesData = JSON.parse(pagesRaw) as { data: RawPage[] };
  log.info(`[FB] Found ${pagesData.data.length} page(s)`);

  // Log each page's Instagram status
  pagesData.data.forEach((page, idx) => {
    const hasIG = !!page.instagram_business_account;
    const hasPic = !!page.picture?.data?.url;
    log.info(`[FB] Page ${idx + 1}: ${page.name} (${page.id}) - Instagram: ${hasIG ? '✓ ' + page.instagram_business_account?.username : '✗ None'} - Picture: ${hasPic ? '✓' : '✗'}`);
  });

  return pagesData.data.map((page) => ({
    id: page.id,
    name: page.name,
    category: page.category ?? 'Page',
    encryptedAccessToken: encrypt(page.access_token),
    tokenExpiresAt: expiresAt.toISOString(),
    instagram: page.instagram_business_account
      ? {
          id: page.instagram_business_account.id,
          name: page.instagram_business_account.name,
          username: page.instagram_business_account.username ?? '',
          followersCount: page.instagram_business_account.followers_count ?? null,
        }
      : undefined,
    pictureUrl: page.picture?.data?.url ?? null,
  }));
}

export type ConfirmPageResult = {
  platform: Platform;
  platformAccountId: string;
  name: string;
  avatarUrl: string | null;
  followerCount: number | null;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  tokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
};

/** Convert a selected pending page into a saveable account record. */
export function pendingPageToResult(page: FacebookPendingPage, platform: 'facebook' | 'instagram'): ConfirmPageResult {
  if (platform === 'instagram' && page.instagram) {
    return {
      platform: Platform.INSTAGRAM,
      platformAccountId: page.instagram.id,
      name: page.instagram.name || `@${page.instagram.username}`,
      avatarUrl: page.pictureUrl,
      followerCount: page.instagram.followersCount,
      encryptedAccessToken: page.encryptedAccessToken, // page token is used for IG Graph API
      encryptedRefreshToken: null,
      tokenExpiresAt: new Date(page.tokenExpiresAt),
      refreshTokenExpiresAt: null,
    };
  }
  return {
    platform: Platform.FACEBOOK,
    platformAccountId: page.id,
    name: page.name,
    avatarUrl: page.pictureUrl,
    followerCount: null,
    encryptedAccessToken: page.encryptedAccessToken,
    encryptedRefreshToken: null,
    tokenExpiresAt: new Date(page.tokenExpiresAt),
    refreshTokenExpiresAt: null,
  };
}
