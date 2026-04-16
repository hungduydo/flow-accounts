import { Platform } from '@prisma/client';
import { google } from 'googleapis';
import { encrypt } from '../../utils/encryption';

const BACKEND_URL = `http://localhost:${process.env.PORT || 4000}`;
const REDIRECT_URI = `${BACKEND_URL}/api/oauth/callback/youtube`;

function getOAuth2Client() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    REDIRECT_URI
  );
}

const YT_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

export function getYouTubeOAuthUrl(state: string): string {
  const oauth2Client = getOAuth2Client();
  return oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: YT_SCOPES,
    state,
    prompt: 'consent', // force refresh token
  });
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

export async function handleYouTubeCallback(code: string): Promise<OAuthResult> {
  const oauth2Client = getOAuth2Client();
  const { tokens } = await oauth2Client.getToken(code);
  oauth2Client.setCredentials(tokens);

  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
  const channelRes = await youtube.channels.list({
    part: ['snippet', 'statistics'],
    mine: true,
  });

  const channel = channelRes.data.items?.[0];
  if (!channel) throw new Error('No YouTube channel found for this account');

  return {
    platform: Platform.YOUTUBE,
    platformAccountId: channel.id!,
    name: channel.snippet?.title || 'YouTube Channel',
    avatarUrl: channel.snippet?.thumbnails?.default?.url || null,
    followerCount: parseInt(channel.statistics?.subscriberCount || '0') || null,
    encryptedAccessToken: encrypt(tokens.access_token!),
    encryptedRefreshToken: tokens.refresh_token ? encrypt(tokens.refresh_token) : null,
    tokenExpiresAt: tokens.expiry_date ? new Date(tokens.expiry_date) : new Date(Date.now() + 3600 * 1000),
    refreshTokenExpiresAt: new Date(Date.now() + 180 * 24 * 3600 * 1000), // ~6 months
  };
}
