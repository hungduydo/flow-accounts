import { Platform } from '@prisma/client';
import { encrypt } from '../../utils/encryption';

const FB_APP_ID = process.env.FACEBOOK_APP_ID!;
const FB_APP_SECRET = process.env.FACEBOOK_APP_SECRET!;
const BACKEND_URL = `http://localhost:${process.env.PORT || 4000}`;
const REDIRECT_URI = `${BACKEND_URL}/api/oauth/callback/facebook`;

const FB_SCOPES = [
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
  });
  return `https://www.facebook.com/v18.0/dialog/oauth?${params}`;
}

type OAuthResult = {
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

export async function handleFacebookCallback(code: string, platformStr: string): Promise<OAuthResult> {
  // Exchange code for access token
  const tokenUrl = new URL('https://graph.facebook.com/v18.0/oauth/access_token');
  tokenUrl.searchParams.set('client_id', FB_APP_ID);
  tokenUrl.searchParams.set('client_secret', FB_APP_SECRET);
  tokenUrl.searchParams.set('redirect_uri', REDIRECT_URI);
  tokenUrl.searchParams.set('code', code);

  const tokenRes = await fetch(tokenUrl.toString());
  if (!tokenRes.ok) throw new Error(`Facebook token exchange failed: ${await tokenRes.text()}`);
  const tokenData = await tokenRes.json() as { access_token: string; expires_in?: number };

  // Exchange for long-lived token (60 days)
  const llTokenUrl = new URL('https://graph.facebook.com/v18.0/oauth/access_token');
  llTokenUrl.searchParams.set('grant_type', 'fb_exchange_token');
  llTokenUrl.searchParams.set('client_id', FB_APP_ID);
  llTokenUrl.searchParams.set('client_secret', FB_APP_SECRET);
  llTokenUrl.searchParams.set('fb_exchange_token', tokenData.access_token);

  const llRes = await fetch(llTokenUrl.toString());
  if (!llRes.ok) throw new Error(`Facebook long-lived token exchange failed: ${await llRes.text()}`);
  const llData = await llRes.json() as { access_token: string; expires_in?: number };

  const accessToken = llData.access_token;
  const expiresAt = llData.expires_in
    ? new Date(Date.now() + llData.expires_in * 1000)
    : new Date(Date.now() + 60 * 24 * 3600 * 1000);

  // Get page or user info
  const platform = platformStr === 'instagram' ? Platform.INSTAGRAM : Platform.FACEBOOK;

  if (platform === Platform.FACEBOOK) {
    const meRes = await fetch(`https://graph.facebook.com/v18.0/me/accounts?access_token=${accessToken}`);
    const meData = await meRes.json() as { data: Array<{ id: string; name: string; access_token: string }> };
    const page = meData.data[0]; // use first page; in full app, let user pick

    return {
      platform,
      platformAccountId: page.id,
      name: page.name,
      avatarUrl: null,
      followerCount: null,
      encryptedAccessToken: encrypt(page.access_token || accessToken),
      encryptedRefreshToken: null,
      tokenExpiresAt: expiresAt,
      refreshTokenExpiresAt: null,
    };
  } else {
    // Instagram: get connected IG account via /me/accounts
    const igRes = await fetch(`https://graph.facebook.com/v18.0/me?fields=instagram_business_account{id,name,followers_count}&access_token=${accessToken}`);
    const igData = await igRes.json() as { instagram_business_account?: { id: string; name: string; followers_count?: number } };
    const ig = igData.instagram_business_account;

    return {
      platform,
      platformAccountId: ig?.id || 'unknown',
      name: ig?.name || 'Instagram Account',
      avatarUrl: null,
      followerCount: ig?.followers_count ?? null,
      encryptedAccessToken: encrypt(accessToken),
      encryptedRefreshToken: null,
      tokenExpiresAt: expiresAt,
      refreshTokenExpiresAt: null,
    };
  }
}
