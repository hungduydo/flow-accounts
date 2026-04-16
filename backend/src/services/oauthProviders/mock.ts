/**
 * Mock OAuth provider — use during development while waiting for real API approval.
 * Set OAUTH_MODE=mock in .env to use this instead of real Facebook/Google OAuth.
 * Never use in production.
 */

import { Platform } from '@prisma/client';
import { encrypt } from '../../utils/encryption';

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';
const BACKEND_URL = `http://localhost:${process.env.PORT || 4000}`;

export function getMockOAuthUrl(platform: string, state: string): string {
  // Redirect to mock callback immediately — simulates OAuth approval
  return `${BACKEND_URL}/api/oauth/callback/${platform}?code=mock_code_${platform}&state=${state}`;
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

const MOCK_ACCOUNTS: Record<string, Omit<OAuthResult, 'platform'>> = {
  facebook: {
    platformAccountId: 'mock_fb_page_001',
    name: 'Mock Facebook Page',
    avatarUrl: null,
    followerCount: 1200,
    encryptedAccessToken: '',
    encryptedRefreshToken: null,
    tokenExpiresAt: new Date(Date.now() + 60 * 24 * 3600 * 1000), // 60 days
    refreshTokenExpiresAt: null,
  },
  instagram: {
    platformAccountId: 'mock_ig_001',
    name: 'Mock Instagram Account',
    avatarUrl: null,
    followerCount: 3400,
    encryptedAccessToken: '',
    encryptedRefreshToken: null,
    tokenExpiresAt: new Date(Date.now() + 60 * 24 * 3600 * 1000),
    refreshTokenExpiresAt: null,
  },
  youtube: {
    platformAccountId: 'mock_yt_channel_001',
    name: 'Mock YouTube Channel',
    avatarUrl: null,
    followerCount: 500,
    encryptedAccessToken: '',
    encryptedRefreshToken: null,
    tokenExpiresAt: new Date(Date.now() + 3600 * 1000), // 1 hour (YouTube style)
    refreshTokenExpiresAt: new Date(Date.now() + 180 * 24 * 3600 * 1000),
  },
};

export async function handleMockCallback(code: string, platformStr: string): Promise<OAuthResult> {
  const platform = platformStr.toUpperCase() as Platform;
  const mockData = MOCK_ACCOUNTS[platformStr] || MOCK_ACCOUNTS.facebook;

  return {
    ...mockData,
    platform,
    encryptedAccessToken: encrypt(`mock_access_token_${platformStr}_${Date.now()}`),
    encryptedRefreshToken: mockData.refreshTokenExpiresAt
      ? encrypt(`mock_refresh_token_${platformStr}_${Date.now()}`)
      : null,
  };
}
