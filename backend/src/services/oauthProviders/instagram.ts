import { Platform } from '@prisma/client';
import { encrypt } from '../../utils/encryption';
import { log } from '../../utils/logger';

const IG_APP_ID = process.env.INSTAGRAM_APP_ID!;
const IG_APP_SECRET = process.env.INSTAGRAM_APP_SECRET!;
const BACKEND_URL = process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 4000}`;
const REDIRECT_URI = `${BACKEND_URL}/api/oauth/callback/instagram`;

const IG_SCOPES = [
  'instagram_business_basic',
  'instagram_business_content_publish',
].join(',');

export function getInstagramOAuthUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: IG_APP_ID,
    redirect_uri: REDIRECT_URI,
    scope: IG_SCOPES,
    state,
    response_type: 'code',
    enable_fb_login: '0',
    force_authentication: '1',
  });
  return `https://www.instagram.com/oauth/authorize?${params}`;
}

export type InstagramBusinessAccount = {
  id: string;
  username: string;
  name: string;
  biography?: string;
  followers_count?: number;
  access_token: string;
};

/**
 * Exchange code for access token and fetch Instagram Business account info
 */
export async function handleInstagramCallback(code: string): Promise<{
  platform: Platform;
  platformAccountId: string;
  name: string;
  avatarUrl: string | null;
  followerCount: number | null;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  tokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
}> {
  log.debug('[IG] Exchanging code for access token');

  // Step 1: Exchange code for short-lived access token
  const tokenRes = await fetch('https://api.instagram.com/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: IG_APP_ID,
      client_secret: IG_APP_SECRET,
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT_URI,
      code,
    }).toString(),
  });

  const tokenRaw = await tokenRes.text();
  log.debug('[IG] Token exchange response', { status: tokenRes.status, body: tokenRaw });
  if (!tokenRes.ok) throw new Error(`Instagram token exchange failed (${tokenRes.status}): ${tokenRaw}`);

  const tokenData = JSON.parse(tokenRaw) as {
    access_token: string;
    user_id: string;
  };

  // Step 2: Exchange for long-lived access token (60 days)
  log.debug('[IG] Exchanging for long-lived token');
  const llUrl = new URL('https://graph.instagram.com/access_token');
  llUrl.searchParams.set('grant_type', 'ig_exchange_token');
  llUrl.searchParams.set('client_secret', IG_APP_SECRET);
  llUrl.searchParams.set('access_token', tokenData.access_token);

  const llRes = await fetch(llUrl.toString());
  const llRaw = await llRes.text();
  log.debug('[IG] Long-lived token response', { status: llRes.status, body: llRaw });
  if (!llRes.ok) throw new Error(`Instagram long-lived token exchange failed (${llRes.status}): ${llRaw}`);
  const llData = JSON.parse(llRaw) as { access_token: string; token_type: string; expires_in: number };

  const accessToken = llData.access_token;
  const expiresAt = new Date(Date.now() + llData.expires_in * 1000);
  const userId = tokenData.user_id;

  // Step 3: Fetch Instagram Business Account details
  log.debug('[IG] Fetching Instagram Business account details');
  const meRes = await fetch(
    `https://graph.instagram.com/v21.0/me?fields=id,username,name,profile_picture_url,followers_count&access_token=${accessToken}`
  );
  const meRaw = await meRes.text();
  log.debug('[IG] Account details response', { status: meRes.status, body: meRaw });
  if (!meRes.ok) throw new Error(`Failed to fetch Instagram account details (${meRes.status}): ${meRaw}`);

  const accountData = JSON.parse(meRaw) as {
    id: string;
    username: string;
    name?: string;
    profile_picture_url?: string;
    followers_count?: number;
  };

  log.info(`[IG] Got account: @${accountData.username} (${accountData.id})`);

  return {
    platform: Platform.INSTAGRAM,
    platformAccountId: accountData.id,
    name: accountData.name || `@${accountData.username}`,
    avatarUrl: accountData.profile_picture_url ?? null,
    followerCount: accountData.followers_count ?? null,
    encryptedAccessToken: encrypt(accessToken),
    encryptedRefreshToken: null,
    tokenExpiresAt: expiresAt,
    refreshTokenExpiresAt: null,
  };
}
